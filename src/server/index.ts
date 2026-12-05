import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, saveSettings, type Settings } from "../core/config.js";
import { Store } from "../core/db/store.js";
import { createServer } from "./app.js";
import { CliRunner, makeCliExecutor } from "../core/ai/runner.js";
import { LearningWorker } from "../core/ai/worker.js";
import { Preparation } from "../core/prepare.js";
import { Devices } from "../core/devices.js";
import { ServerListener } from "./network.js";
import { TailscaleServe } from "./tailscale.js";

const config = loadConfig();
mkdirSync(config.dataDir, { recursive: true });
const store = new Store(path.join(config.dataDir, "ingestudy.sqlite"));
const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(here, "../../web");

// 공용 인터넷에 열지 않는다 (명세 3장).
let settings: Settings = config;
let worker = new LearningWorker(store, new CliRunner(settings.aiTool, makeCliExecutor(settings.aiBinPath)), settings.aiDailyLimit);
const preparation = new Preparation(store, () => worker, () => settings.vaultPath, () => settings.aiDailyLimit, () => settings.prefetchCards);
const devices = new Devices(store.db);
const server = createServer({ store, getWorker: () => worker, getSettings: () => settings,
  updateSettings: (input) => {
    const next = saveSettings(config.dataDir, input);
    settings = next;
    worker = new LearningWorker(store, new CliRunner(next.aiTool, makeCliExecutor(next.aiBinPath)), next.aiDailyLimit);
    return next;
  }, preparation, webDir, vaultConfigured: config.vaultPath !== null, devices, tailscale: new TailscaleServe(config.port),
  network: { status: () => network.status(), setEnabled: (enabled) => network.setEnabled(enabled) } });
// 기본은 이 PC에서만 접속. 같은 네트워크 열기는 PC 화면(기기)에서 켠다(명세 14장).
const network = new ServerListener(server, config.port, store.getMeta("lan_access") === "on",
  (enabled) => store.setMeta("lan_access", enabled ? "on" : "off"));
void network.start();
