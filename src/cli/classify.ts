import { mkdirSync } from "node:fs";
import path from "node:path";
import { CliRunner, makeCliExecutor } from "../core/ai/runner.js";
import { LearningWorker } from "../core/ai/worker.js";
import { loadConfig } from "../core/config.js";
import { Store } from "../core/db/store.js";
import { ingestIncidents } from "../core/pipeline.js";
import { FsVaultReader } from "../core/vault/reader.js";

const config = loadConfig();
if (!config.vaultPath) {
  console.error("INGESTUDY_VAULT 환경 변수로 볼트 경로를 지정하세요.");
  process.exit(2);
}
mkdirSync(config.dataDir, { recursive: true });
const store = new Store(path.join(config.dataDir, "ingestudy.sqlite"));
try {
  const scan = await ingestIncidents(new FsVaultReader(config.vaultPath), store);
  const worker = new LearningWorker(store, new CliRunner(config.aiTool, makeCliExecutor(config.aiBinPath)), config.aiDailyLimit);
  const classification = await worker.classifyPending();
  console.log(JSON.stringify({ scan, classification }, null, 2));
  if (classification.failed > 0) process.exitCode = 1;
} finally {
  store.close();
}
