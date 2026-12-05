import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, saveSettings, type Settings } from "../core/config.js";
import { Store } from "../core/db/store.js";
import { createServer } from "./app.js";
import { CliRunner, makeCliExecutor } from "../core/ai/runner.js";
import { LearningWorker } from "../core/ai/worker.js";
import { Preparation } from "../core/prepare.js";

const config = loadConfig();
mkdirSync(config.dataDir, { recursive: true });
const store = new Store(path.join(config.dataDir, "ingestudy.sqlite"));
const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(here, "../../web");

// 공용 인터넷에 열지 않는다 (명세 3장). 이 PC에서만 접속.
let settings: Settings = config;
let worker = new LearningWorker(store, new CliRunner(settings.aiTool, makeCliExecutor(settings.aiBinPath)), settings.aiDailyLimit);
const preparation = new Preparation(store, () => worker, () => settings.vaultPath, () => settings.aiDailyLimit, () => settings.prefetchCards);
createServer({ store, getWorker: () => worker, getSettings: () => settings,
  updateSettings: (input) => {
    const next = saveSettings(config.dataDir, input);
    settings = next;
    worker = new LearningWorker(store, new CliRunner(next.aiTool, makeCliExecutor(next.aiBinPath)), next.aiDailyLimit);
    return next;
  }, preparation, webDir, vaultConfigured: config.vaultPath !== null }).listen(config.port, "127.0.0.1", () => {
  console.log(`Ingestudy: http://127.0.0.1:${config.port}`);
});
