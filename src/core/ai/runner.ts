import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** 학습 작업자 호출은 이 어댑터를 거친다. CLI에는 필요한 프롬프트만 stdin으로 전달한다. */

export type AiJobKind = "classify" | "generate_set" | "evaluate";
export type AiJobTrigger = "batch" | "feedback" | "incident";

export interface AiRunRequest {
  kind: AiJobKind;
  trigger: AiJobTrigger;
  /** 실행 도구에 넘길 프롬프트. 볼트 원문은 필요한 부분만, 민감 정보를 가린 뒤 넣는다. */
  prompt: string;
  timeoutMs?: number;
}

export interface AiRunResult {
  ok: boolean;
  /** 실행 도구 이름 (예: claude-cli, codex-cli, api) */
  tool: string;
  durationMs: number;
  output?: string;
  /** 실패 사유. 한도 초과는 `limit`로 표시해 다음 배치로 미룬다 */
  error?: { code: "not_configured" | "limit" | "timeout" | "failed"; message: string };
}

export interface AiRunner {
  readonly name: string;
  run(req: AiRunRequest): Promise<AiRunResult>;
}

/** 테스트에서 실행 도구를 대체할 수 있도록 프로세스 호출 경계를 분리한다. */
export type CliExecutor = (command: string, args: string[], prompt: string, timeoutMs: number) => Promise<{ stdout: string; code: number | null; timedOut: boolean }>;

export class CliNotFoundError extends Error {}

export function resolveCli(command: "claude" | "codex", options: {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (file: string) => boolean;
  readFile?: (file: string) => string;
  node?: string;
  override?: string | null;
} = {}): { command: string; args: string[] } {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;
  const readFile = options.readFile ?? ((file: string) => readFileSync(file, "utf8"));
  const node = options.node ?? process.execPath;
  const overrideName = `INGESTUDY_${command.toUpperCase()}_BIN`;
  const override = options.override ?? env[overrideName];
  if (override) {
    const file = platform === "win32" ? path.win32.resolve(override) : path.resolve(override);
    if (!exists(file) || !/\.(exe|js|mjs|cjs)$/i.test(file)) {
      throw new CliNotFoundError(`${overrideName}에 실행 가능한 .exe 또는 JavaScript 진입점 경로를 지정하세요: ${file}`);
    }
    return /\.exe$/i.test(file) ? { command: file, args: [] } : { command: node, args: [file] };
  }
  if (platform !== "win32") return { command, args: [] };
  const dirs = (env.PATH ?? env.Path ?? "").split(";").filter(Boolean);
  for (const dir of dirs) {
    const file = path.win32.join(dir, `${command}.exe`);
    if (exists(file)) return { command: file, args: [] };
  }
  const roots = [...new Set([env.APPDATA && path.win32.join(env.APPDATA, "npm"), env.npm_config_prefix, ...dirs].filter((value): value is string => Boolean(value)))];
  const packageName = command === "claude" ? ["@anthropic-ai", "claude-code"] : ["@openai", "codex"];
  for (const root of roots) {
    const packageDir = path.win32.join(root, "node_modules", ...packageName);
    const manifest = path.win32.join(packageDir, "package.json");
    if (!exists(manifest)) continue;
    let bin: unknown;
    try {
      const metadata: unknown = JSON.parse(readFile(manifest));
      if (metadata && typeof metadata === "object" && "bin" in metadata) bin = metadata.bin;
    } catch { continue; }
    const entry = typeof bin === "string" ? bin : bin && typeof bin === "object" && command in bin ? (bin as Record<string, unknown>)[command] : undefined;
    if (typeof entry !== "string") continue;
    const file = path.win32.resolve(packageDir, entry);
    if (!exists(file)) continue;
    if (/\.exe$/i.test(file)) return { command: file, args: [] };
    if (/\.(js|mjs|cjs)$/i.test(file)) return { command: node, args: [file] };
  }
  throw new CliNotFoundError(`${command} 실행 도구를 찾지 못했습니다. 설치 상태와 PATH를 확인하거나 ${overrideName}에 .exe 또는 JavaScript 진입점 경로를 지정하세요.`);
}

export function makeCliExecutor(override?: string | null): CliExecutor { return (command, args, prompt, timeoutMs) => new Promise((resolve, reject) => {
  let target: ReturnType<typeof resolveCli>;
  try { target = resolveCli(command as "claude" | "codex", { override }); } catch (error) { reject(error); return; }
  const child = spawn(target.command, [...target.args, ...args], { shell: false, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  let stdout = "";
  let timedOut = false;
  const maxOutput = 1024 * 1024;
  const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
    if (stdout.length > maxOutput) child.kill();
  });
  child.on("error", (error) => {
    clearTimeout(timer);
    reject((error as NodeJS.ErrnoException).code === "ENOENT" ? new CliNotFoundError(`${command} 실행 파일을 시작하지 못했습니다: ${target.command} (${error.message})`) : error);
  });
  child.on("close", (code) => { clearTimeout(timer); resolve({ stdout, code, timedOut }); });
  child.stdin.end(prompt);
}); }

export const executeCli = makeCliExecutor();

export async function probeCli(tool: "claude" | "codex", override?: string | null): Promise<{ path: string; version: string }> {
  const target = resolveCli(tool, { override });
  return new Promise((resolve, reject) => {
    const child = spawn(target.command, [...target.args, "--version"], { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const timer = setTimeout(() => child.kill(), 5000);
    child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error("실행 도구 버전을 확인할 수 없습니다."));
      resolve({ path: target.args[0] ?? target.command, version: output.trim().slice(0, 200) });
    });
  });
}

export class CliRunner implements AiRunner {
  readonly name: string;
  private readonly command: string;
  private readonly args: string[];

  constructor(tool: "claude" | "codex" = "claude", private readonly execute: CliExecutor = executeCli) {
    this.command = tool;
    this.args = tool === "claude" ? ["-p"] : ["exec", "-"];
    this.name = `${tool}-cli`;
  }

  async run(req: AiRunRequest): Promise<AiRunResult> {
    const start = Date.now();
    try {
      const result = await this.execute(this.command, this.args, req.prompt, req.timeoutMs ?? 120_000);
      const durationMs = Date.now() - start;
      if (result.timedOut) return { ok: false, tool: this.name, durationMs, error: { code: "timeout", message: "실행 시간이 초과되었습니다." } };
      if (result.code !== 0 || !result.stdout.trim()) return { ok: false, tool: this.name, durationMs, error: { code: "failed", message: `실행 도구가 결과 없이 종료되었습니다 (code: ${result.code ?? "unknown"}).` } };
      return { ok: true, tool: this.name, durationMs, output: result.stdout.trim() };
    } catch (error) {
      return { ok: false, tool: this.name, durationMs: Date.now() - start, error: { code: error instanceof CliNotFoundError ? "not_configured" : "failed", message: error instanceof Error ? error.message : "실행 도구를 시작할 수 없습니다." } };
    }
  }
}

/** 아직 어댑터를 고르지 않은 상태. 항상 not_configured로 실패한다. */
export class NotConfiguredRunner implements AiRunner {
  readonly name = "not-configured";
  async run(_req: AiRunRequest): Promise<AiRunResult> {
    return { ok: false, tool: this.name, durationMs: 0, error: { code: "not_configured", message: "AI 어댑터가 설정되지 않았습니다." } };
  }
}
