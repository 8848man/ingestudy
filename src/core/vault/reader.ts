import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

/**
 * 볼트 읽기 어댑터.
 *
 * - 읽기 전용이다. 이 모듈은 볼트에 어떤 파일도 만들거나 고치지 않는다.
 * - 범위는 볼트 루트 아래 `projects/`·`wiki/`의 `.md` 파일뿐이다.
 *   `raw/`·`reviews/`·숨김 폴더(`.obsidian/`, `.mcp-state/` 등)와 그 밖의 모든 경로는 읽지 않는다.
 * - 경로는 항상 볼트 루트 기준 상대 경로이며 `/`로 구분한다.
 */

export const ALLOWED_ROOTS = ["projects", "wiki"] as const;

export interface VaultFileInfo {
  /** 볼트 루트 기준 상대 경로 (`/` 구분) */
  path: string;
  mtimeMs: number;
  size: number;
}

export interface VaultFile extends VaultFileInfo {
  content: string;
  sha256: string;
}

export interface VaultReader {
  /** 읽기 범위 안의 `.md` 파일 목록 (내용은 읽지 않음) */
  list(): Promise<VaultFileInfo[]>;
  /** 범위 안의 파일 하나를 읽는다. 범위 밖이면 예외 */
  read(relPath: string): Promise<VaultFile>;
}

export class VaultScopeError extends Error {
  constructor(relPath: string, reason: string) {
    super(`볼트 읽기 범위 밖: ${relPath} (${reason})`);
    this.name = "VaultScopeError";
  }
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

/** 상대 경로가 읽기 범위 안인지 문자열만으로 판단한다. */
export function isInScope(relPath: string): boolean {
  const norm = path.posix.normalize(relPath.split("\\").join("/"));
  if (norm.startsWith("/") || norm.startsWith("../") || norm === "..") return false;
  const parts = norm.split("/");
  const top = parts[0];
  if (!top || !(ALLOWED_ROOTS as readonly string[]).includes(top)) return false;
  if (parts.some((seg) => seg.startsWith(".") || seg === "")) return false;
  return norm.toLowerCase().endsWith(".md");
}

export class FsVaultReader implements VaultReader {
  private readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  async list(): Promise<VaultFileInfo[]> {
    const realRoot = await fs.realpath(this.root);
    const out: VaultFileInfo[] = [];
    for (const top of ALLOWED_ROOTS) {
      const dir = path.join(this.root, top);
      try {
        const st = await fs.lstat(dir);
        if (!st.isDirectory()) continue;
      } catch {
        continue;
      }
      await this.walk(dir, realRoot, out);
    }
    out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return out;
  }

  private async walk(dir: string, realRoot: string, out: VaultFileInfo[]): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.name.startsWith(".")) continue;
      const abs = path.join(dir, ent.name);
      // 심볼릭 링크는 따라가지 않는다 (범위 밖으로 나가는 것을 막음).
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        await this.walk(abs, realRoot, out);
      } else if (ent.isFile() && ent.name.toLowerCase().endsWith(".md")) {
        const rel = toPosix(path.relative(this.root, abs));
        if (!isInScope(rel)) continue;
        const st = await fs.stat(abs);
        out.push({ path: rel, mtimeMs: st.mtimeMs, size: st.size });
      }
    }
  }

  async read(relPath: string): Promise<VaultFile> {
    if (!isInScope(relPath)) throw new VaultScopeError(relPath, "허용 폴더·확장자가 아님");
    const abs = path.resolve(this.root, relPath);
    const realRoot = await fs.realpath(this.root);
    const realAbs = await fs.realpath(abs);
    const relReal = toPosix(path.relative(realRoot, realAbs));
    if (!isInScope(relReal)) throw new VaultScopeError(relPath, "실제 경로가 허용 폴더 밖");
    // 읽기 전용 플래그로만 연다.
    const handle = await fs.open(realAbs, "r");
    try {
      const st = await handle.stat();
      const content = await handle.readFile({ encoding: "utf8" });
      return {
        path: path.posix.normalize(relPath.split("\\").join("/")),
        mtimeMs: st.mtimeMs,
        size: st.size,
        content,
        sha256: sha256(content),
      };
    } finally {
      await handle.close();
    }
  }
}
