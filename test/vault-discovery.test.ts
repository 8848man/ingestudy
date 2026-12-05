import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { checkVault, obsidianVaultPaths } from "../src/core/vault/discovery.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it("허용 범위의 Markdown 건수만으로 네 가지 볼트 상태를 판정한다", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ingestudy-discovery-")); dirs.push(root);
  const ready = path.join(root, "ready");
  const empty = path.join(root, "empty");
  const different = path.join(root, "different");
  mkdirSync(path.join(ready, "projects"), { recursive: true });
  mkdirSync(path.join(ready, "raw"));
  writeFileSync(path.join(ready, "projects", "합성.md"), "합성 기록");
  writeFileSync(path.join(ready, "raw", "비공개.md"), "읽지 않음");
  mkdirSync(path.join(empty, "wiki"), { recursive: true });
  mkdirSync(different);
  writeFileSync(path.join(different, "note.md"), "범위 밖");
  expect(await checkVault(ready)).toEqual({ status: "ready", count: 1 });
  expect(await checkVault(empty)).toEqual({ status: "empty", count: 0 });
  expect(await checkVault(different)).toEqual({ status: "different_structure", count: 0 });
  expect(await checkVault(path.join(root, "missing"))).toEqual({ status: "unavailable", count: 0 });
});

it("Obsidian 설정에서 경로 목록 외의 값은 버린다", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ingestudy-discovery-")); dirs.push(root);
  const file = path.join(root, "obsidian.json");
  const vault = path.join(root, "vault");
  writeFileSync(file, JSON.stringify({ vaults: { one: { path: vault, secret: "discard" }, two: { path: "relative" } }, token: "discard" }));
  expect(await obsidianVaultPaths(file)).toEqual([vault]);
});
