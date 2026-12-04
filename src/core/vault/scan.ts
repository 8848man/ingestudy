import type { Store } from "../db/store.js";
import type { VaultFile, VaultReader } from "./reader.js";

/**
 * 증분 처리 (명세 12·13장): 수정 시각·크기가 그대로면 파일을 읽지 않고,
 * 바뀌었으면 읽어서 해시를 비교한다. 해시까지 같으면 시각만 맞춘다.
 * `force`면 모든 파일을 읽는다 (파서가 바뀌어 다시 뽑아야 할 때).
 */

export interface ScanResult {
  added: VaultFile[];
  changed: VaultFile[];
  unchanged: string[];
  removed: string[];
}

export async function scanChanges(reader: VaultReader, store: Store, now: string, filter?: (path: string) => boolean, force = false): Promise<ScanResult> {
  const result: ScanResult = { added: [], changed: [], unchanged: [], removed: [] };
  const files = (await reader.list()).filter((f) => !filter || filter(f.path));
  const seen = new Set<string>();

  for (const info of files) {
    seen.add(info.path);
    const prev = store.getSource(info.path);
    if (!force && prev && prev.deleted_at === null && prev.mtime_ms === info.mtimeMs && prev.size === info.size) {
      result.unchanged.push(info.path);
      continue;
    }
    const file = await reader.read(info.path);
    if (prev && prev.deleted_at === null && prev.sha256 === file.sha256) {
      store.touchSource(prev.id, file.mtimeMs, file.size);
      // force(파서가 바뀐 경우)면 내용이 같아도 다시 처리하게 changed로 돌려준다.
      if (force) result.changed.push(file);
      else result.unchanged.push(info.path);
      continue;
    }
    store.upsertSource(file, now);
    (prev && prev.deleted_at === null ? result.changed : result.added).push(file);
  }

  for (const src of store.allSources()) {
    if (src.deleted_at !== null || seen.has(src.path)) continue;
    if (filter && !filter(src.path)) continue;
    store.markSourceDeleted(src.id, now);
    result.removed.push(src.path);
  }
  return result;
}
