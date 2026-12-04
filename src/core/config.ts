import path from "node:path";

export interface AppConfig {
  /** 볼트 루트. 환경 변수 INGESTUDY_VAULT. 없으면 볼트를 읽지 않는다. */
  vaultPath: string | null;
  /** 앱 데이터 폴더 (SQLite). 기본 ./data (Git 제외) */
  dataDir: string;
  port: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    vaultPath: env.INGESTUDY_VAULT ? path.resolve(env.INGESTUDY_VAULT) : null,
    dataDir: path.resolve(env.INGESTUDY_DATA_DIR ?? "data"),
    port: Number(env.INGESTUDY_PORT ?? 4317),
  };
}
