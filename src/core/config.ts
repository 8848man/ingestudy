import path from "node:path";

export interface AppConfig {
  /** 볼트 루트. 환경 변수 INGESTUDY_VAULT. 없으면 볼트를 읽지 않는다. */
  vaultPath: string | null;
  /** 앱 데이터 폴더 (SQLite). 기본 ./data (Git 제외) */
  dataDir: string;
  port: number;
  /** 로컬 실행 도구와 하루 호출 상한 */
  aiTool: "claude" | "codex";
  aiDailyLimit: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const aiTool = env.INGESTUDY_AI_TOOL ?? "claude";
  if (aiTool !== "claude" && aiTool !== "codex") throw new Error("INGESTUDY_AI_TOOL은 claude 또는 codex여야 합니다.");
  const aiDailyLimit = Number(env.INGESTUDY_AI_DAILY_LIMIT ?? 20);
  if (!Number.isInteger(aiDailyLimit) || aiDailyLimit < 1) throw new Error("INGESTUDY_AI_DAILY_LIMIT는 1 이상의 정수여야 합니다.");
  return {
    vaultPath: env.INGESTUDY_VAULT ? path.resolve(env.INGESTUDY_VAULT) : null,
    dataDir: path.resolve(env.INGESTUDY_DATA_DIR ?? "data"),
    port: Number(env.INGESTUDY_PORT ?? 4317),
    aiTool,
    aiDailyLimit,
  };
}
