import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../core/config.js";
import { Store } from "../core/db/store.js";
import { createServer } from "./app.js";

const config = loadConfig();
mkdirSync(config.dataDir, { recursive: true });
const store = new Store(path.join(config.dataDir, "ingestudy.sqlite"));
const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(here, "../../web");

// 공용 인터넷에 열지 않는다 (명세 3장). 이 PC에서만 접속.
createServer({ store, webDir, vaultConfigured: config.vaultPath !== null }).listen(config.port, "127.0.0.1", () => {
  console.log(`Ingestudy: http://127.0.0.1:${config.port}`);
});
