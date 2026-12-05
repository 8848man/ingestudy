import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface Settings {
  vaultPath: string | null;
  obsidianDiscoveryAllowed: boolean;
  /** 읽기 범위는 볼트 보안 경계에 따라 고정된다. */
  vaultScope: readonly ["projects", "wiki"];
  aiTool: "claude" | "codex";
  aiBinPath: string | null;
  aiDailyLimit: number;
  prefetchCards: number;
}

export interface AppConfig extends Settings {
  dataDir: string;
  port: number;
}

const scope = ["projects", "wiki"] as const;
const keys = ["vaultPath", "obsidianDiscoveryAllowed", "aiTool", "aiBinPath", "aiDailyLimit", "prefetchCards"] as const;

export function validateSettings(value: unknown): Omit<Settings, "vaultScope"> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("설정 형식이 올바르지 않습니다.");
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => !keys.includes(key as typeof keys[number]))) throw new Error("알 수 없는 설정 항목이 있습니다.");
  if (input.vaultPath !== null && (typeof input.vaultPath !== "string" || !path.isAbsolute(input.vaultPath))) throw new Error("볼트 루트는 절대 경로여야 합니다.");
  if (input.obsidianDiscoveryAllowed === undefined) input.obsidianDiscoveryAllowed = false;
  if (typeof input.obsidianDiscoveryAllowed !== "boolean") throw new Error("Obsidian 설정 읽기 허락이 올바르지 않습니다.");
  if (input.aiTool !== "claude" && input.aiTool !== "codex") throw new Error("실행 도구는 claude 또는 codex여야 합니다.");
  if (input.aiBinPath !== null && (typeof input.aiBinPath !== "string" || !path.isAbsolute(input.aiBinPath))) throw new Error("실행 경로는 절대 경로여야 합니다.");
  if (!Number.isInteger(input.aiDailyLimit) || (input.aiDailyLimit as number) < 1 || (input.aiDailyLimit as number) > 1000) throw new Error("하루 호출 상한은 1~1000이어야 합니다.");
  if (!Number.isInteger(input.prefetchCards) || (input.prefetchCards as number) < 0 || (input.prefetchCards as number) > 100) throw new Error("미리 만들 카드 수는 0~100이어야 합니다.");
  return input as unknown as Omit<Settings, "vaultScope">;
}

export function settingsFile(dataDir: string): string { return path.join(dataDir, "settings.json"); }

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const dataDir = path.resolve(env.INGESTUDY_DATA_DIR ?? "data");
  const file = settingsFile(dataDir);
  const saved: Record<string, unknown> = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown> : {};
  const defaults = {
    vaultPath: env.INGESTUDY_VAULT ? path.resolve(env.INGESTUDY_VAULT) : null,
    obsidianDiscoveryAllowed: false,
    aiTool: env.INGESTUDY_AI_TOOL ?? "claude",
    aiBinPath: env.INGESTUDY_AI_BIN ? path.resolve(env.INGESTUDY_AI_BIN) : null,
    aiDailyLimit: Number(env.INGESTUDY_AI_DAILY_LIMIT ?? 20),
    prefetchCards: Number(env.INGESTUDY_PREFETCH_CARDS ?? 6),
  };
  const settings = validateSettings({ ...defaults, ...saved });
  const port = Number(env.INGESTUDY_PORT ?? 4317);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("서버 포트가 올바르지 않습니다.");
  return { ...settings, vaultScope: scope, dataDir, port };
}

/** 완전한 설정 스냅샷을 원자적으로 저장한다. dataDir와 port는 환경에서만 고른다. */
export function saveSettings(dataDir: string, input: unknown): Settings {
  const settings = validateSettings(input);
  mkdirSync(dataDir, { recursive: true });
  const file = settingsFile(dataDir);
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(settings, null, 2) + "\n", { mode: 0o600 });
  renameSync(temporary, file);
  return { ...settings, vaultScope: scope };
}
