import { mkdirSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "../core/config.js";
import { Store } from "../core/db/store.js";
import { CliRunner, makeCliExecutor } from "../core/ai/runner.js";
import { LearningWorker } from "../core/ai/worker.js";
import { generateCards } from "../core/ai/cards.js";

const config = loadConfig();
mkdirSync(config.dataDir, { recursive: true });
const store = new Store(path.join(config.dataDir, "ingestudy.sqlite"));
try {
  const result = await generateCards(store, new LearningWorker(store, new CliRunner(config.aiTool, makeCliExecutor(config.aiBinPath)), config.aiDailyLimit), config.prefetchCards);
  console.log(`카드 생성: ${result.generated}, 실패: ${result.failed}, 다음 배치로 연기: ${result.deferred}`);
} finally { store.close(); }
