import { cpSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const FIXTURE_VAULT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures/vault");

/** 합성 fixture 볼트를 임시 폴더로 복사한다 (원본 fixture는 바꾸지 않음). */
export function copyFixtureVault(): { root: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ingestudy-vault-"));
  const root = path.join(dir, "vault");
  cpSync(FIXTURE_VAULT, root, { recursive: true });
  return { root, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
