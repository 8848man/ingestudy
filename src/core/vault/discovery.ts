import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { FsVaultReader } from "./reader.js";

export type VaultCheck = { status: "ready" | "empty" | "different_structure" | "unavailable"; count: number };

/** 원문은 읽지 않고 허용 범위의 파일 건수만 확인한다. */
export async function checkVault(root: string): Promise<VaultCheck> {
  try {
    const stat = await fs.stat(root);
    if (!stat.isDirectory()) return { status: "unavailable", count: 0 };
    const count = (await new FsVaultReader(root).list()).length;
    if (count > 0) return { status: "ready", count };
    const entries = await fs.readdir(root, { withFileTypes: true });
    const hasScope = entries.some((entry) => entry.isDirectory() && (entry.name === "projects" || entry.name === "wiki"));
    return { status: hasScope ? "empty" : "different_structure", count: 0 };
  } catch { return { status: "unavailable", count: 0 }; }
}

export function obsidianConfigPath(platform = process.platform, home = os.homedir(), appData = process.env.APPDATA): string {
  if (platform === "win32") return path.join(appData ?? path.join(home, "AppData", "Roaming"), "obsidian", "obsidian.json");
  if (platform === "darwin") return path.join(home, "Library", "Application Support", "obsidian", "obsidian.json");
  return path.join(home, ".config", "obsidian", "obsidian.json");
}

/** 설정 파일에서는 경로 목록만 꺼내며, 다른 값은 보관하거나 기록하지 않는다. */
export async function obsidianVaultPaths(file = obsidianConfigPath()): Promise<string[]> {
  try {
    const value: unknown = JSON.parse(await fs.readFile(file, "utf8"));
    if (!value || typeof value !== "object") return [];
    const vaults = (value as { vaults?: unknown }).vaults;
    if (!vaults || typeof vaults !== "object") return [];
    return [...new Set(Object.values(vaults).flatMap((item) => {
      const candidate = item && typeof item === "object" ? (item as { path?: unknown }).path : null;
      return typeof candidate === "string" && path.isAbsolute(candidate) ? [path.resolve(candidate)] : [];
    }))];
  } catch { return []; }
}

/** 홈 바로 아래와 한 단계 아래에서만 Obsidian 볼트 표식을 찾는다. */
export async function commonVaultPaths(home = os.homedir()): Promise<string[]> {
  const found: string[] = [];
  async function inspect(dir: string, depth: number): Promise<void> {
    try {
      if ((await fs.stat(path.join(dir, ".obsidian"))).isDirectory()) found.push(dir);
    } catch { /* 표식 없음 */ }
    if (depth === 0) return;
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    await Promise.all(entries.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith(".")).map((entry) => inspect(path.join(dir, entry.name), depth - 1)));
  }
  await inspect(home, 2);
  return found;
}
