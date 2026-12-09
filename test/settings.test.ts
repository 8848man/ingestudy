import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { loadConfig, saveSettings } from "../src/core/config.js";
import { Store } from "../src/core/db/store.js";
import { createServer } from "../src/server/app.js";
import { obsidianConfigPath } from "../src/core/vault/discovery.js";

const tempDirs: string[] = [];
afterEach(() => { for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it("로컬 설정은 환경 변수보다 우선하고 읽기 범위는 고정된다", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ingestudy-settings-"));
  tempDirs.push(dir);
  const vault = path.join(dir, "vault");
  saveSettings(dir, { vaultPath: vault, aiTool: "codex", aiBinPath: null, aiDailyLimit: 7, prefetchCards: 2 });
  const config = loadConfig({ INGESTUDY_DATA_DIR: dir, INGESTUDY_AI_TOOL: "claude", INGESTUDY_AI_DAILY_LIMIT: "20" });
  expect(config.aiTool).toBe("codex");
  expect(config.aiDailyLimit).toBe(7);
  expect(config.vaultScope).toEqual(["projects", "wiki"]);
  expect(JSON.parse(readFileSync(path.join(dir, "settings.json"), "utf8"))).not.toHaveProperty("vaultScope");
  expect(() => saveSettings(dir, { vaultPath: vault, aiTool: "codex", aiBinPath: null, aiDailyLimit: 7, prefetchCards: 2, vaultScope: ["raw"] })).toThrow();
});

it("설정 변경은 localhost 요청과 같은 출처만 허용한다", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ingestudy-settings-"));
  tempDirs.push(dir);
  const store = new Store();
  let settings = loadConfig({ INGESTUDY_DATA_DIR: dir });
  const server = createServer({ store, webDir: null, vaultConfigured: false, getSettings: () => settings,
    updateSettings: (input) => { settings = { ...settings, ...saveSettings(dir, input) }; return settings; } });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const body = { vaultPath: null, aiTool: "codex", aiBinPath: null, aiDailyLimit: 5, prefetchCards: 4 };
    expect((await fetch(`${base}/api/settings`)).status).toBe(200);
    expect((await fetch(`${base}/api/settings`, { method: "PUT", headers: { "content-type": "application/json", origin: "http://elsewhere.test" }, body: JSON.stringify(body) })).status).toBe(403);
    expect((await fetch(`${base}/api/settings`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, vaultScope: ["raw"] }) })).status).toBe(400);
    expect((await fetch(`${base}/api/settings`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).status).toBe(200);
    expect(settings.aiTool).toBe("codex");
  } finally { server.close(); store.close(); }
});

it("허락 전에는 Obsidian 설정 파일의 볼트 경로를 후보에 넣지 않는다", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ingestudy-settings-")); tempDirs.push(dir);
  const configFile = obsidianConfigPath(process.platform, dir, dir);
  mkdirSync(path.dirname(configFile), { recursive: true });
  const vault = path.join(dir, "external-vault");
  writeFileSync(configFile, JSON.stringify({ vaults: { one: { path: vault } } }));
  const previous = { APPDATA: process.env.APPDATA, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.APPDATA = dir;
  process.env.HOME = dir;
  process.env.USERPROFILE = dir;
  const store = new Store();
  let settings = loadConfig({ INGESTUDY_DATA_DIR: dir });
  const server = createServer({ store, webDir: null, vaultConfigured: false, getSettings: () => settings });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const before = await (await fetch(`${base}/api/vault/candidates`)).json() as { candidates: string[] };
    expect(before.candidates).not.toContain(vault);
    settings = { ...settings, obsidianDiscoveryAllowed: true };
    const after = await (await fetch(`${base}/api/vault/candidates`)).json() as { candidates: string[] };
    expect(after.candidates).toContain(vault);
  } finally {
    server.close(); store.close();
    for (const key of ["APPDATA", "HOME", "USERPROFILE"] as const) {
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
  }
});
