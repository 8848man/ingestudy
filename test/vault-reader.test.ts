import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FsVaultReader, isInScope, VaultScopeError } from "../src/core/vault/reader.js";
import { copyFixtureVault } from "./helpers.js";

function snapshot(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else out.set(abs, `${statSync(abs).mtimeMs}:${createHash("sha256").update(readFileSync(abs)).digest("hex")}`);
    }
  };
  walk(root);
  return out;
}

describe("isInScope", () => {
  it.each([
    ["projects/demo-app.md", true],
    ["wiki/index.md", true],
    ["projects/demo-app/작업 방식 메모/2026-11.md", true],
    ["raw/inbox/a.md", false],
    ["reviews/2026-11-30-review.md", false],
    [".obsidian/hidden.md", false],
    ["projects/.hidden/a.md", false],
    ["AGENTS.md", false],
    ["projects/demo-app/notes.txt", false],
    ["projects/../raw/inbox/a.md", false],
    ["../outside/projects/a.md", false],
    ["/etc/projects/a.md", false],
    ["projects\\..\\raw\\a.md", false],
  ])("%s → %s", (p, expected) => {
    expect(isInScope(p)).toBe(expected);
  });
});

describe("FsVaultReader", () => {
  let cleanup = () => {};
  afterEach(() => cleanup());

  it("projects/·wiki/의 .md만 나열한다", async () => {
    const v = copyFixtureVault();
    cleanup = v.cleanup;
    const list = await new FsVaultReader(v.root).list();
    const paths = list.map((f) => f.path);
    expect(paths).toContain("projects/demo-app.md");
    expect(paths).toContain("wiki/비동기 테스트 패턴.md");
    expect(paths).toContain("projects/demo-app/작업 방식 메모/2026-11-2.md");
    for (const p of paths) expect(p.startsWith("projects/") || p.startsWith("wiki/")).toBe(true);
    expect(paths.some((p) => p.endsWith(".txt"))).toBe(false);
    expect(paths.some((p) => p.includes(".obsidian"))).toBe(false);
  });

  it("범위 밖 경로는 읽기를 거부한다", async () => {
    const v = copyFixtureVault();
    cleanup = v.cleanup;
    const r = new FsVaultReader(v.root);
    await expect(r.read("raw/inbox/2026-11-30_codex_should-not-read.md")).rejects.toBeInstanceOf(VaultScopeError);
    await expect(r.read("reviews/2026-11-30-review.md")).rejects.toBeInstanceOf(VaultScopeError);
    await expect(r.read(".obsidian/hidden.md")).rejects.toBeInstanceOf(VaultScopeError);
    await expect(r.read("AGENTS.md")).rejects.toBeInstanceOf(VaultScopeError);
    await expect(r.read("projects/../raw/inbox/2026-11-30_codex_should-not-read.md")).rejects.toBeInstanceOf(VaultScopeError);
  });

  it("읽은 내용에 해시를 붙이고, 볼트 파일을 하나도 바꾸지 않는다", async () => {
    const v = copyFixtureVault();
    cleanup = v.cleanup;
    const before = snapshot(v.root);
    const r = new FsVaultReader(v.root);
    for (const f of await r.list()) {
      const file = await r.read(f.path);
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(file.content).not.toContain("SECRET_");
    }
    expect(snapshot(v.root)).toEqual(before);
  });
});
