import { appendFileSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NotConfiguredRunner } from "../src/core/ai/runner.js";
import { Store } from "../src/core/db/store.js";
import { ingestIncidents } from "../src/core/pipeline.js";
import { FsVaultReader, type VaultReader } from "../src/core/vault/reader.js";
import { scanChanges } from "../src/core/vault/scan.js";
import { copyFixtureVault } from "./helpers.js";

const WORK = "projects/demo-app/작업 방식 메모/2026-11.md";

/** read 호출 수를 세는 래퍼 — 바뀌지 않은 파일을 읽지 않는지 확인 */
function counting(inner: VaultReader) {
  const reads: string[] = [];
  const reader: VaultReader = { list: () => inner.list(), read: (p) => (reads.push(p), inner.read(p)) };
  return { reader, reads };
}

describe("scanChanges (증분)", () => {
  let cleanup = () => {};
  afterEach(() => cleanup());

  it("처음엔 모두 추가, 다음엔 읽지 않고 건너뜀, 내용이 바뀌면 그 파일만", async () => {
    const v = copyFixtureVault();
    cleanup = v.cleanup;
    const store = new Store();
    const { reader, reads } = counting(new FsVaultReader(v.root));

    const first = await scanChanges(reader, store, "t1");
    expect(first.added.length).toBeGreaterThan(5);
    expect(first.changed).toHaveLength(0);

    reads.length = 0;
    const second = await scanChanges(reader, store, "t2");
    expect(second.added).toHaveLength(0);
    expect(second.changed).toHaveLength(0);
    expect(reads).toHaveLength(0);

    appendFileSync(path.join(v.root, WORK), "- 막힌 것: 새로 추가된 막힘\n");
    reads.length = 0;
    const third = await scanChanges(reader, store, "t3");
    expect(third.changed.map((f) => f.path)).toEqual([WORK]);
    expect(reads).toEqual([WORK]);
    expect(store.getSource(WORK)!.version).toBe(2);
  });

  it("수정 시각만 바뀌고 내용이 같으면 변경으로 보지 않는다", async () => {
    const v = copyFixtureVault();
    cleanup = v.cleanup;
    const store = new Store();
    const reader = new FsVaultReader(v.root);
    await scanChanges(reader, store, "t1");
    const later = new Date(Date.now() + 60_000);
    utimesSync(path.join(v.root, WORK), later, later);
    const r = await scanChanges(reader, store, "t2");
    expect(r.changed).toHaveLength(0);
    expect(r.unchanged).toContain(WORK);
    expect(store.getSource(WORK)!.version).toBe(1);
  });

  it("지워진 파일은 deleted로 표시한다", async () => {
    const v = copyFixtureVault();
    cleanup = v.cleanup;
    const store = new Store();
    const reader = new FsVaultReader(v.root);
    await scanChanges(reader, store, "t1");
    rmSync(path.join(v.root, "wiki/index.md"));
    const r = await scanChanges(reader, store, "t2");
    expect(r.removed).toEqual(["wiki/index.md"]);
    expect(store.getSource("wiki/index.md")!.deleted_at).toBe("t2");
  });
});

describe("ingestIncidents", () => {
  let cleanup = () => {};
  afterEach(() => cleanup());

  it("월별 기록에서 Incident를 뽑고, 다시 실행해도 늘지 않는다", async () => {
    const v = copyFixtureVault();
    cleanup = v.cleanup;
    const store = new Store();
    const reader = new FsVaultReader(v.root);

    const r1 = await ingestIncidents(reader, store, "t1");
    // 작업 방식 메모 5 + 시리즈 2편 1 + sample-cli 2 + 해결된 이슈 2
    expect(r1.incidentsInserted).toBe(10);
    expect(r1.filesAdded).toBe(4);
    expect(store.activeIncidents()).toHaveLength(10);
    // Incident 출처가 아닌 파일은 Source로도 기록하지 않는다
    expect(store.getSource("wiki/index.md")).toBeUndefined();

    const r2 = await ingestIncidents(reader, store, "t2");
    expect(r2.incidentsInserted).toBe(0);
    expect(r2.filesUnchanged).toBe(4);
    expect(store.activeIncidents()).toHaveLength(10);
  });

  it("줄이 바뀌면 이전 Incident는 지우지 않고 superseded로 남긴다", async () => {
    const v = copyFixtureVault();
    cleanup = v.cleanup;
    const store = new Store();
    const reader = new FsVaultReader(v.root);
    await ingestIncidents(reader, store, "t1");

    const abs = path.join(v.root, WORK);
    const text = readFileSync(abs, "utf8").replace("테스트가 먼저 끝남", "테스트가 먼저 끝남(고침)");
    writeFileSync(abs, text);
    const r = await ingestIncidents(reader, store, "t2");
    expect(r.incidentsInserted).toBe(1);
    expect(r.incidentsSuperseded).toBe(1);
    expect(store.activeIncidents()).toHaveLength(10);
    expect(store.allIncidents()).toHaveLength(11);
  });

  it("파일이 사라지면 그 Incident를 superseded로 돌린다", async () => {
    const v = copyFixtureVault();
    cleanup = v.cleanup;
    const store = new Store();
    const reader = new FsVaultReader(v.root);
    await ingestIncidents(reader, store, "t1");
    rmSync(path.join(v.root, "projects/demo-app/해결된 이슈/2026-11.md"));
    const r = await ingestIncidents(reader, store, "t2");
    expect(r.filesRemoved).toBe(1);
    expect(store.activeIncidents()).toHaveLength(8);
  });
});

describe("AI 어댑터 자리", () => {
  it("설정 전에는 not_configured로 실패한다 (실제 호출 없음)", async () => {
    const r = await new NotConfiguredRunner().run({ kind: "classify", trigger: "batch", prompt: "x" });
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe("not_configured");
  });
});

describe("파서 버전", () => {
  it("저장된 파서 버전이 다르면 바뀌지 않은 파일도 다시 파싱한다", async () => {
    const v = copyFixtureVault();
    const store = new Store();
    try {
      const { reader, reads } = counting(new FsVaultReader(v.root));
      await ingestIncidents(reader, store, "t1");
      reads.length = 0;
      store.setMeta("incident_parser_version", "0");
      const r = await ingestIncidents(reader, store, "t2");
      expect(reads).toHaveLength(4);
      expect(r.incidentsKept).toBe(10);
      expect(r.incidentsInserted).toBe(0);
      reads.length = 0;
      await ingestIncidents(reader, store, "t3");
      expect(reads).toHaveLength(0);
    } finally {
      v.cleanup();
    }
  });
});
