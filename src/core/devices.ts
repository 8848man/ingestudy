import { createHash, randomBytes, randomInt } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

/**
 * 폰 페어링과 기기 관리 (명세 14장).
 * PC가 일회성 코드를 발급 → 폰이 코드로 연결 요청 → PC에서 승인 → 기기별 토큰. 기기별 해제.
 * 토큰 원문은 폰에만 남고, 여기에는 SHA-256 해시만 저장한다.
 */

export type DeviceStatus = "pending" | "approved" | "revoked";

export interface Device {
  id: number;
  name: string;
  status: DeviceStatus;
  createdAt: string;
  approvedAt: string | null;
  lastSeenAt: string | null;
}

export interface PairingCode {
  code: string;
  expiresAt: string;
}

interface DeviceRow {
  id: number;
  name: string;
  status: DeviceStatus;
  created_at: string;
  approved_at: string | null;
  last_seen_at: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS device (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  approved_at TEXT,
  last_seen_at TEXT,
  revoked_at TEXT
);`;

/** 코드 유효 시간과 틀린 입력 허용 횟수. 횟수를 넘기면 코드를 버린다(무차별 대입 방지). */
export const CODE_TTL_MS = 10 * 60 * 1000;
export const CODE_MAX_FAILURES = 5;
/** 승인 대기 기기는 이 수까지만 둔다. 넘으면 새 요청을 받지 않는다. */
export const MAX_PENDING = 5;
/** 마지막 접속 시각은 이 간격보다 자주 쓰지 않는다. */
const SEEN_WRITE_INTERVAL_MS = 60 * 1000;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function toDevice(row: DeviceRow): Device {
  return { id: row.id, name: row.name, status: row.status, createdAt: row.created_at, approvedAt: row.approved_at, lastSeenAt: row.last_seen_at };
}

export type PairResult =
  | { ok: true; token: string; device: Device }
  | { ok: false; error: "invalid_code" | "invalid_name" | "too_many_pending" };

export class Devices {
  private code: { value: string; expiresAt: number; failures: number } | null = null;

  constructor(private readonly db: DatabaseSync, private readonly now: () => Date = () => new Date()) {
    db.exec(SCHEMA);
  }

  /** 새 코드를 발급한다. 이전 코드는 무효가 된다. */
  issueCode(): PairingCode {
    const value = String(randomInt(0, 1_000_000)).padStart(6, "0");
    this.code = { value, expiresAt: this.now().getTime() + CODE_TTL_MS, failures: 0 };
    return this.currentCode()!;
  }

  currentCode(): PairingCode | null {
    if (!this.code || this.code.expiresAt <= this.now().getTime()) return null;
    return { code: this.code.value, expiresAt: new Date(this.code.expiresAt).toISOString() };
  }

  clearCode(): void { this.code = null; }

  /** 폰의 연결 요청. 코드가 맞으면 코드를 쓰고 승인 대기 기기를 만든다. */
  pair(code: unknown, name: unknown): PairResult {
    if (typeof name !== "string" || !name.trim() || name.trim().length > 40) return { ok: false, error: "invalid_name" };
    const current = this.currentCode() ? this.code : null;
    if (!current || typeof code !== "string" || code.trim() !== current.value) {
      if (current && ++current.failures >= CODE_MAX_FAILURES) this.code = null;
      return { ok: false, error: "invalid_code" };
    }
    const pending = (this.db.prepare("SELECT COUNT(*) AS n FROM device WHERE status = 'pending'").get() as { n: number }).n;
    if (pending >= MAX_PENDING) return { ok: false, error: "too_many_pending" };
    this.code = null;
    const token = randomBytes(32).toString("base64url");
    const result = this.db.prepare("INSERT INTO device (name, token_hash, created_at) VALUES (?, ?, ?)")
      .run(name.trim(), hashToken(token), this.now().toISOString());
    return { ok: true, token, device: this.get(Number(result.lastInsertRowid))! };
  }

  get(id: number): Device | undefined {
    const row = this.db.prepare("SELECT * FROM device WHERE id = ?").get(id) as DeviceRow | undefined;
    return row ? toDevice(row) : undefined;
  }

  /** 해제한 기기는 목록에서 뺀다. */
  list(): Device[] {
    return (this.db.prepare("SELECT * FROM device WHERE status != 'revoked' ORDER BY id").all() as unknown as DeviceRow[]).map(toDevice);
  }

  approve(id: number): boolean {
    return this.db.prepare("UPDATE device SET status = 'approved', approved_at = ? WHERE id = ? AND status = 'pending'")
      .run(this.now().toISOString(), id).changes > 0;
  }

  /** 승인 거절과 해제를 함께 맡는다. 토큰은 다시 쓸 수 없다. */
  revoke(id: number): boolean {
    return this.db.prepare("UPDATE device SET status = 'revoked', revoked_at = ? WHERE id = ? AND status != 'revoked'")
      .run(this.now().toISOString(), id).changes > 0;
  }

  /** 토큰으로 기기를 찾는다. 승인된 기기면 마지막 접속 시각을 갱신한다. */
  authenticate(token: string | null): Device | null {
    if (!token) return null;
    const row = this.db.prepare("SELECT * FROM device WHERE token_hash = ?").get(hashToken(token)) as DeviceRow | undefined;
    if (!row) return null;
    if (row.status === "approved") {
      const now = this.now();
      if (!row.last_seen_at || now.getTime() - Date.parse(row.last_seen_at) >= SEEN_WRITE_INTERVAL_MS) {
        this.db.prepare("UPDATE device SET last_seen_at = ? WHERE id = ?").run(now.toISOString(), row.id);
        row.last_seen_at = now.toISOString();
      }
    }
    return toDevice(row);
  }
}
