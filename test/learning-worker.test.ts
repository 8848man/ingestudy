import { describe, expect, it } from "vitest";
import { CliNotFoundError, CliRunner, resolveCli, type AiRunner } from "../src/core/ai/runner.js";
import { LearningWorker, redactForAi } from "../src/core/ai/worker.js";
import { Store } from "../src/core/db/store.js";
import { ingestIncidents } from "../src/core/pipeline.js";
import { FsVaultReader } from "../src/core/vault/reader.js";
import { copyFixtureVault } from "./helpers.js";

describe("학습 작업자", () => {
  it("Windows에서 환경 변수, PATH 실행 파일, npm 진입점 순서로 찾는다", () => {
    const files = new Set([
      "C:\\tools\\claude.exe",
      "C:\\npm\\codex.exe",
      "C:\\npm\\node_modules\\@openai\\codex\\package.json",
      "C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js",
      "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\package.json",
      "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js",
      "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe",
    ]);
    const manifests = new Map([
      ["C:\\npm\\node_modules\\@openai\\codex\\package.json", JSON.stringify({ bin: { codex: "bin/codex.js" } })],
      ["C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\package.json", JSON.stringify({ bin: { claude: "bin/claude.exe" } })],
    ]);
    const options = { platform: "win32" as const, exists: (file: string) => files.has(file), readFile: (file: string) => manifests.get(file) ?? "", node: "C:\\node\\node.exe" };
    expect(resolveCli("claude", { ...options, env: { INGESTUDY_CLAUDE_BIN: "C:\\tools\\claude.exe" } })).toEqual({ command: "C:\\tools\\claude.exe", args: [] });
    expect(resolveCli("codex", { ...options, env: { PATH: "C:\\npm" } })).toEqual({ command: "C:\\npm\\codex.exe", args: [] });
    files.delete("C:\\npm\\codex.exe");
    expect(resolveCli("codex", { ...options, env: { PATH: "C:\\npm" } })).toEqual({ command: "C:\\node\\node.exe", args: ["C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js"] });
    expect(resolveCli("claude", { ...options, env: { PATH: "C:\\npm" } })).toEqual({ command: "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe", args: [] });
    manifests.set("C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\package.json", JSON.stringify({ bin: { claude: "cli.js" } }));
    expect(resolveCli("claude", { ...options, env: { PATH: "C:\\npm" } })).toEqual({ command: "C:\\node\\node.exe", args: ["C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js"] });
    manifests.set("C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\package.json", JSON.stringify({ bin: "cli.js" }));
    expect(resolveCli("claude", { ...options, env: { PATH: "C:\\npm" } })).toEqual({ command: "C:\\node\\node.exe", args: ["C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js"] });
    expect(() => resolveCli("claude", { ...options, env: { APPDATA: "C:\\users\\test" } })).toThrow(/INGESTUDY_CLAUDE_BIN/);
    expect(() => resolveCli("claude", { ...options, env: { INGESTUDY_CLAUDE_BIN: "C:\\npm\\claude.cmd" } })).toThrow(/JavaScript/);
  });

  it("실행 전 도구 탐색 실패는 기록하지만 하루 호출 상한을 쓰지 않는다", async () => {
    const store = new Store();
    try {
      const runner = new CliRunner("claude", async () => { throw new CliNotFoundError("합성 실행 도구 없음"); });
      const worker = new LearningWorker(store, runner, 1, () => new Date("2026-12-04T12:00:00"));
      const request = { kind: "evaluate" as const, trigger: "batch" as const, prompt: "합성 입력" };
      expect((await worker.run(request)).error?.code).toBe("not_configured");
      expect((await worker.run(request)).error?.code).toBe("not_configured");
      expect(store.allJobs()).toHaveLength(2);
    } finally { store.close(); }
  });

  it("CLI에 프롬프트를 stdin으로 전달하고 실패를 결과로 돌려준다", async () => {
    const calls: unknown[][] = [];
    const runner = new CliRunner("claude", async (...args) => {
      calls.push(args);
      return { stdout: '{"category":"concept_gap","confidence":0.8}', code: 0, timedOut: false };
    });
    const result = await runner.run({ kind: "classify", trigger: "batch", prompt: "합성 막힘" });
    expect(result.ok).toBe(true);
    expect(calls[0]?.slice(0, 3)).toEqual(["claude", ["-p"], "합성 막힘"]);
    const failed = await new CliRunner("codex", async () => ({ stdout: "", code: 2, timedOut: false })).run({ kind: "evaluate", trigger: "feedback", prompt: "합성 답" });
    expect(failed.error?.code).toBe("failed");
  });

  it("미분류 사건만 분류하고 하루 상한·호출 기록을 유지한다", async () => {
    const fixture = copyFixtureVault();
    const store = new Store();
    try {
      await ingestIncidents(new FsVaultReader(fixture.root), store, "2026-12-04T00:00:00Z");
      let calls = 0;
      const runner: AiRunner = {
        name: "fake-cli",
        async run(req) {
          calls++;
          const ids = (JSON.parse(req.prompt.slice(req.prompt.lastIndexOf("막힘: ") + 4)) as Array<{ id: string }>).map((item) => item.id);
          return { ok: true, tool: "fake-cli", durationMs: 4, output: JSON.stringify(ids.map((id) => ({ id, category: "tool_usage", confidence: 0.7 }))) };
        },
      };
      const clock = () => new Date("2026-12-04T12:00:00");
      const worker = new LearningWorker(store, runner, 2, clock);
      expect(await worker.classifyPending()).toEqual({ classified: 10, deferred: 0, failed: 0 });
      expect(calls).toBe(1);
      expect(store.allJobs()).toHaveLength(1);
      expect(store.activeIncidents().filter((r) => r.category === "tool_usage")).toHaveLength(10);
      expect(await worker.classifyPending()).toEqual({ classified: 0, deferred: 0, failed: 0 });
      expect(calls).toBe(1);
    } finally { store.close(); fixture.cleanup(); }
  });

  it("51건은 50건과 1건으로 나누고, 호출 한도에 걸린 나머지는 남긴다", async () => {
    const store = new Store();
    try {
      const now = "2026-12-04T12:00:00";
      const source = store.upsertSource({ path: "projects/synthetic.md", mtimeMs: 1, size: 1, sha256: "synthetic" }, now);
      store.replaceIncidents(source, "projects/synthetic.md", Array.from({ length: 51 }, (_, index) => ({
        id: `synthetic-${index}`, kind: "work_note_blocked" as const, projectSlug: "synthetic", month: "2026-12",
        occurredOn: null, issueId: null, quote: `합성 막힘 ${index}`, links: [],
      })), now);
      const sizes: number[] = [];
      const runner: AiRunner = { name: "fake-cli", async run(req) {
        const ids = (JSON.parse(req.prompt.slice(req.prompt.lastIndexOf("막힘: ") + 4)) as Array<{ id: string }>).map((item) => item.id);
        sizes.push(ids.length);
        return { ok: true, tool: "fake-cli", durationMs: 1, output: JSON.stringify(ids.map((id) => ({ id, category: "tool_usage", confidence: 0.8 }))) };
      } };
      const worker = new LearningWorker(store, runner, 1, () => new Date(now));
      expect(await worker.classifyPending()).toEqual({ classified: 50, deferred: 1, failed: 0 });
      expect(sizes).toEqual([50]);
      expect(store.unclassifiedIncidents()).toHaveLength(1);
    } finally { store.close(); }
  });

  it("잘못된 분류는 실패로 기록하고 원본 사건을 미분류로 둔다", async () => {
    const fixture = copyFixtureVault();
    const store = new Store();
    try {
      await ingestIncidents(new FsVaultReader(fixture.root), store);
      const runner: AiRunner = { name: "fake-cli", async run(req) {
        const ids = (JSON.parse(req.prompt.slice(req.prompt.lastIndexOf("막힘: ") + 4)) as Array<{ id: string }>).map((item) => item.id);
        return { ok: true, tool: "fake-cli", durationMs: 2, output: JSON.stringify(ids.map((id) => ({ id, category: "unknown", confidence: 0.7 }))) };
      } };
      const result = await new LearningWorker(store, runner, 1).classifyPending();
      expect(result).toEqual({ classified: 0, deferred: 0, failed: 10 });
      expect(store.allJobs()[0]?.status).toBe("failed");
      expect(store.activeIncidents().every((r) => r.category === null)).toBe(true);
    } finally { store.close(); fixture.cleanup(); }
  });

  it("프롬프트에서 알려진 비밀·연락처 패턴을 가린다", () => {
    expect(redactForAi("token=abc123 user@example.com 010-1234-5678")).toBe("token=[REDACTED:secret] [REDACTED:email] [REDACTED:phone]");
    const redacted = redactForAi(JSON.stringify([{ id: "synthetic", quote: "token=abc123 다음 단계" }]));
    expect(JSON.parse(redacted)).toEqual([{ id: "synthetic", quote: "token=[REDACTED:secret] 다음 단계" }]);
  });
});
