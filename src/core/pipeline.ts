import type { Store } from "./db/store.js";
import { isIncidentSource, PARSER_VERSION, parseIncidents } from "./incident/parser.js";
import type { VaultReader } from "./vault/reader.js";
import { scanChanges } from "./vault/scan.js";

export interface IngestReport {
  filesAdded: number;
  filesChanged: number;
  filesUnchanged: number;
  filesRemoved: number;
  incidentsInserted: number;
  incidentsSuperseded: number;
  incidentsKept: number;
}

/** 0단계 일괄 처리: 바뀐 월별 기록 파일만 읽어 Incident를 반영한다. */
export async function ingestIncidents(reader: VaultReader, store: Store, now = new Date().toISOString()): Promise<IngestReport> {
  const force = store.getMeta("incident_parser_version") !== PARSER_VERSION;
  const scan = await scanChanges(reader, store, now, isIncidentSource, force);
  const report: IngestReport = {
    filesAdded: scan.added.length,
    filesChanged: scan.changed.length,
    filesUnchanged: scan.unchanged.length,
    filesRemoved: scan.removed.length,
    incidentsInserted: 0,
    incidentsSuperseded: 0,
    incidentsKept: 0,
  };
  for (const file of [...scan.added, ...scan.changed]) {
    const src = store.getSource(file.path);
    if (!src) continue;
    const r = store.replaceIncidents(src.id, file.path, parseIncidents(file.path, file.content), now);
    report.incidentsInserted += r.inserted;
    report.incidentsSuperseded += r.superseded;
    report.incidentsKept += r.kept;
  }
  store.setMeta("incident_parser_version", PARSER_VERSION);
  return report;
}
