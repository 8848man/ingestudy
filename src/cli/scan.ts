import { mkdirSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "../core/config.js";
import { Store } from "../core/db/store.js";
import { ingestIncidents } from "../core/pipeline.js";
import { FsVaultReader } from "../core/vault/reader.js";

/** 볼트에서 바뀐 월별 기록만 읽어 Incident를 반영하고 건수만 출력한다 (원문은 출력하지 않음). */
const config = loadConfig();
if (!config.vaultPath) {
  console.error("INGESTUDY_VAULT 환경 변수로 볼트 경로를 지정하세요.");
  process.exit(2);
}
mkdirSync(config.dataDir, { recursive: true });
const store = new Store(path.join(config.dataDir, "ingestudy.sqlite"));
const report = await ingestIncidents(new FsVaultReader(config.vaultPath), store);
const active = store.activeIncidents();
const byKind = active.reduce<Record<string, number>>((acc, r) => ((acc[r.kind] = (acc[r.kind] ?? 0) + 1), acc), {});
console.log(JSON.stringify({ report, activeIncidents: active.length, byKind }, null, 2));
store.close();
