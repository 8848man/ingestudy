import { DatabaseSync } from "node:sqlite";
import type { IncidentDraft } from "../incident/types.js";
import type { AiJobKind, AiJobTrigger, AiRunResult } from "../ai/runner.js";
import type { IncidentCategory } from "../incident/types.js";
import { KNOWN_CHECK_FIRST_INTERVAL_INDEX, nextReviewIntervalIndex, reviewDueAt } from "../reviewSchedule.js";

/**
 * 로컬 SQLite 저장소 (명세 11장의 일부: Source·Incident).
 * 볼트는 원본, 이 DB는 파생본이다. 볼트 파일이 바뀌면 파생 레코드를 갱신하고 이전 버전은 남긴다.
 */

export interface SourceRow {
  id: number;
  path: string;
  kind: string;
  mtime_ms: number;
  size: number;
  sha256: string;
  fetched_at: string;
  version: number;
  deleted_at: string | null;
}

export interface IncidentRow {
  id: string;
  source_id: number;
  source_path: string;
  kind: string;
  project_slug: string;
  month: string;
  occurred_on: string | null;
  issue_id: string | null;
  quote: string;
  links_json: string;
  category: string | null;
  confidence: number | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  version: number;
  superseded_at: string | null;
}

export interface GenerationJobRow {
  id: number;
  kind: AiJobKind;
  trigger: AiJobTrigger;
  tool: string;
  day: string;
  status: "running" | "succeeded" | "failed";
  duration_ms: number | null;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface CardRow {
  id: string;
  incident_id: string;
  title: string;
  reason: string;
  explanation: string;
  example: string;
  question: string;
  rubric_json: string;
  model_answer: string;
  task_text?: string | null;
  source_path: string;
  created_at: string;
}

export interface AnswerRow {
  id: number;
  card_id: string;
  answer: string;
  evaluation_json: string | null;
  evaluation_status: string;
  feedback: string | null;
  feedback_note: string | null;
  created_at: string;
}

export interface FollowUpRow {
  answer_id: number;
  status: "pending" | "ready" | "failed" | "deferred";
  card_id: string | null;
  reason: string | null;
}

export interface AppealRow {
  answer_id: number;
  reason: string;
  status: "pending" | "done" | "failed" | "deferred";
  evaluation_json: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS source (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'vault_note',
  mtime_ms REAL NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS incident (
  id TEXT PRIMARY KEY,
  source_id INTEGER NOT NULL REFERENCES source(id),
  source_path TEXT NOT NULL,
  kind TEXT NOT NULL,
  project_slug TEXT NOT NULL,
  month TEXT NOT NULL,
  occurred_on TEXT,
  issue_id TEXT,
  quote TEXT NOT NULL,
  links_json TEXT NOT NULL,
  category TEXT,
  confidence REAL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  superseded_at TEXT
);
CREATE INDEX IF NOT EXISTS incident_source ON incident(source_id);
CREATE TABLE IF NOT EXISTS generation_job (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  trigger TEXT NOT NULL,
  tool TEXT NOT NULL,
  day TEXT NOT NULL,
  status TEXT NOT NULL,
  duration_ms INTEGER,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS generation_job_day ON generation_job(day);
CREATE TABLE IF NOT EXISTS card (
  id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL REFERENCES incident(id),
  title TEXT NOT NULL,
  reason TEXT NOT NULL,
  explanation TEXT NOT NULL,
  example TEXT NOT NULL,
  question TEXT NOT NULL,
  rubric_json TEXT NOT NULL,
  model_answer TEXT NOT NULL,
  task_text TEXT,
  source_path TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS card_queue (
  card_id TEXT PRIMARY KEY REFERENCES card(id),
  position INTEGER NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',
  batch_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS answer (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id TEXT NOT NULL REFERENCES card(id),
  answer TEXT NOT NULL,
  evaluation_json TEXT,
  evaluation_status TEXT NOT NULL DEFAULT 'pending',
  feedback TEXT,
  feedback_note TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS feedback_follow_up (
  answer_id INTEGER PRIMARY KEY REFERENCES answer(id),
  status TEXT NOT NULL,
  card_id TEXT REFERENCES card(id),
  reason TEXT
);
CREATE TABLE IF NOT EXISTS evaluation_appeal (
  answer_id INTEGER PRIMARY KEY REFERENCES answer(id),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  evaluation_json TEXT
);
CREATE TABLE IF NOT EXISTS answer_client (
  client_id TEXT PRIMARY KEY,
  answer_id INTEGER NOT NULL UNIQUE REFERENCES answer(id)
);
CREATE TABLE IF NOT EXISTS known_check (
  check_card_id TEXT PRIMARY KEY REFERENCES card(id),
  original_card_id TEXT NOT NULL REFERENCES card(id),
  status TEXT NOT NULL DEFAULT 'pending',
  answer_id INTEGER REFERENCES answer(id)
);
CREATE TABLE IF NOT EXISTS review_schedule (
  card_id TEXT PRIMARY KEY REFERENCES card(id),
  interval_index INTEGER NOT NULL,
  due_at TEXT NOT NULL,
  last_answer_id INTEGER NOT NULL REFERENCES answer(id)
);
CREATE TABLE IF NOT EXISTS review_attempt (
  answer_id INTEGER PRIMARY KEY REFERENCES answer(id),
  card_id TEXT NOT NULL REFERENCES card(id),
  status TEXT NOT NULL DEFAULT 'pending'
);
CREATE TABLE IF NOT EXISTS action_task (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id TEXT NOT NULL REFERENCES card(id),
  answer_id INTEGER NOT NULL UNIQUE REFERENCES answer(id),
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  result TEXT,
  created_at TEXT NOT NULL,
  followed_at TEXT
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

export class Store {
  readonly db: DatabaseSync;

  constructor(file: string = ":memory:") {
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
    const columns = this.db.prepare("PRAGMA table_info(card)").all() as unknown as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "task_text")) this.db.exec("ALTER TABLE card ADD COLUMN task_text TEXT");
    this.db.exec(`INSERT OR IGNORE INTO card_queue (card_id, position, batch_id)
      SELECT id, rowid, 'legacy' FROM card WHERE id NOT IN (SELECT card_id FROM card_queue)`);
  }

  close(): void {
    this.db.close();
  }

  getMeta(key: string): string | undefined {
    const r = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
    return r?.value;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  allSources(): SourceRow[] {
    return this.db.prepare("SELECT * FROM source ORDER BY path").all() as unknown as SourceRow[];
  }

  getSource(path: string): SourceRow | undefined {
    return this.db.prepare("SELECT * FROM source WHERE path = ?").get(path) as unknown as SourceRow | undefined;
  }

  /** 새 Source를 넣거나, 내용이 바뀐 Source의 해시·버전을 올린다. id를 돌려준다. */
  upsertSource(info: { path: string; mtimeMs: number; size: number; sha256: string }, now: string): number {
    const prev = this.getSource(info.path);
    if (!prev) {
      const r = this.db
        .prepare("INSERT INTO source (path, mtime_ms, size, sha256, fetched_at) VALUES (?, ?, ?, ?, ?)")
        .run(info.path, info.mtimeMs, info.size, info.sha256, now);
      return Number(r.lastInsertRowid);
    }
    const contentChanged = prev.sha256 !== info.sha256 || prev.deleted_at !== null;
    this.db
      .prepare(
        "UPDATE source SET mtime_ms = ?, size = ?, sha256 = ?, fetched_at = ?, version = version + ?, deleted_at = NULL WHERE id = ?",
      )
      .run(info.mtimeMs, info.size, info.sha256, now, contentChanged ? 1 : 0, prev.id);
    return prev.id;
  }

  /** 내용은 같고 수정 시각만 바뀐 경우: 시각만 맞춘다. */
  touchSource(id: number, mtimeMs: number, size: number): void {
    this.db.prepare("UPDATE source SET mtime_ms = ?, size = ? WHERE id = ?").run(mtimeMs, size, id);
  }

  markSourceDeleted(id: number, now: string): void {
    this.db.prepare("UPDATE source SET deleted_at = ? WHERE id = ?").run(now, id);
    this.db
      .prepare("UPDATE incident SET superseded_at = ? WHERE source_id = ? AND superseded_at IS NULL")
      .run(now, id);
  }

  /**
   * 한 Source에서 파싱한 Incident 목록을 반영한다.
   * - 같은 id가 이미 있으면 그대로 둔다(분류 등 사용자 수정 보존).
   * - 새 id는 넣는다.
   * - 이번 파싱에 없는 기존 id는 지우지 않고 superseded_at을 채운다(이전 버전 보존).
   */
  replaceIncidents(sourceId: number, sourcePath: string, drafts: IncidentDraft[], now: string): { inserted: number; superseded: number; kept: number } {
    const existing = this.db
      .prepare("SELECT id, superseded_at FROM incident WHERE source_id = ?")
      .all(sourceId) as unknown as Array<{ id: string; superseded_at: string | null }>;
    const existingIds = new Map(existing.map((r) => [r.id, r.superseded_at]));
    const nextIds = new Set(drafts.map((d) => d.id));
    let inserted = 0;
    let superseded = 0;
    let kept = 0;
    const insert = this.db.prepare(
      `INSERT INTO incident (id, source_id, source_path, kind, project_slug, month, occurred_on, issue_id, quote, links_json,
        category, confidence, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'adapter', ?, ?)`,
    );
    const revive = this.db.prepare("UPDATE incident SET superseded_at = NULL, updated_at = ?, version = version + 1 WHERE id = ?");
    const supersede = this.db.prepare("UPDATE incident SET superseded_at = ?, updated_at = ? WHERE id = ?");
    this.db.exec("BEGIN");
    try {
      for (const d of drafts) {
        if (existingIds.has(d.id)) {
          if (existingIds.get(d.id) !== null) revive.run(now, d.id);
          kept++;
          continue;
        }
        insert.run(d.id, sourceId, sourcePath, d.kind, d.projectSlug, d.month, d.occurredOn, d.issueId, d.quote, JSON.stringify(d.links), now, now);
        inserted++;
      }
      for (const [id, sup] of existingIds) {
        if (!nextIds.has(id) && sup === null) {
          supersede.run(now, now, id);
          superseded++;
        }
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return { inserted, superseded, kept };
  }

  activeIncidents(): IncidentRow[] {
    return this.db
      .prepare("SELECT * FROM incident WHERE superseded_at IS NULL ORDER BY occurred_on DESC, id")
      .all() as unknown as IncidentRow[];
  }

  allIncidents(): IncidentRow[] {
    return this.db.prepare("SELECT * FROM incident ORDER BY id").all() as unknown as IncidentRow[];
  }

  /** 호출 전 자리를 예약한다. 실행 전 도구 탐색 실패만 하루 상한에서 제외한다. */
  reserveJob(kind: AiJobKind, trigger: AiJobTrigger, tool: string, day: string, limit: number, now: string): number | null {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const count = this.db.prepare("SELECT count(*) AS count FROM generation_job WHERE day = ? AND (error_code IS NULL OR error_code <> 'not_configured')").get(day) as { count: number };
      if (count.count >= limit) {
        this.db.exec("COMMIT");
        return null;
      }
      const result = this.db.prepare("INSERT INTO generation_job (kind, trigger, tool, day, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'running', ?, ?)").run(kind, trigger, tool, day, now, now);
      this.db.exec("COMMIT");
      return Number(result.lastInsertRowid);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  finishJob(id: number, result: AiRunResult, now: string): void {
    this.db.prepare("UPDATE generation_job SET status = ?, duration_ms = ?, error_code = ?, error_message = ?, updated_at = ? WHERE id = ?")
      .run(result.ok ? "succeeded" : "failed", result.durationMs, result.error?.code ?? null, result.error?.message ?? null, now, id);
  }

  allJobs(): GenerationJobRow[] {
    return this.db.prepare("SELECT * FROM generation_job ORDER BY id").all() as unknown as GenerationJobRow[];
  }

  unclassifiedIncidents(): IncidentRow[] {
    return this.db.prepare("SELECT * FROM incident WHERE superseded_at IS NULL AND category IS NULL ORDER BY occurred_on, id").all() as unknown as IncidentRow[];
  }

  setIncidentCategory(id: string, category: IncidentCategory, confidence: number, now: string): void {
    this.db.prepare("UPDATE incident SET category = ?, confidence = ?, updated_at = ?, version = version + 1 WHERE id = ? AND superseded_at IS NULL AND category IS NULL")
      .run(category, confidence, now, id);
  }

  getIncident(id: string): IncidentRow | undefined {
    return this.db.prepare("SELECT * FROM incident WHERE id = ? AND superseded_at IS NULL").get(id) as unknown as IncidentRow | undefined;
  }

  cardForIncident(id: string): CardRow | undefined {
    return this.db.prepare("SELECT * FROM card WHERE incident_id = ?").get(id) as unknown as CardRow | undefined;
  }

  saveCard(card: Omit<CardRow, "created_at">, now: string, priority = false, maxPending?: number): void {
    this.db.prepare(`INSERT INTO card (id, incident_id, title, reason, explanation, example, question, rubric_json, model_answer, task_text, source_path, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(card.id, card.incident_id, card.title, card.reason, card.explanation, card.example, card.question, card.rubric_json, card.model_answer, card.task_text ?? null, card.source_path, now);
    const next = this.db.prepare(`SELECT ${priority ? "COALESCE(min(position), 0) - 1" : "COALESCE(max(position), 0) + 1"} AS position FROM card_queue`).get() as { position: number };
    this.db.prepare("INSERT INTO card_queue (card_id, position, batch_id) VALUES (?, ?, ?)").run(card.id, next.position, priority ? "incident_priority" : "batch");
    if (priority && maxPending !== undefined) {
      const rows = this.db.prepare("SELECT card_id FROM card_queue WHERE status = 'pending' ORDER BY position").all() as unknown as Array<{ card_id: string }>;
      // 현재 화면에 있을 수 있는 맨 앞 카드는 폐기하지 않고, 뒤쪽만 줄인다.
      for (const row of rows.slice(Math.max(maxPending, 2))) {
        this.db.prepare("UPDATE card_queue SET status = 'discarded' WHERE card_id = ?").run(row.card_id);
      }
    }
  }

  activeCards(): CardRow[] {
    return this.db.prepare(`SELECT card.* FROM card JOIN card_queue queue ON queue.card_id = card.id
      JOIN incident ON incident.id = card.incident_id
      WHERE incident.superseded_at IS NULL AND queue.status = 'pending'
      ORDER BY queue.position`).all() as unknown as CardRow[];
  }

  /** 완료한 카드까지 보존하고, 피드백이 바뀐 지점 뒤의 대기 카드만 교체한다. */
  replaceQueueAfter(cardId: string, cards: Array<Omit<CardRow, "created_at"> >, batchId: string, now: string, knownCheck = false): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare("SELECT position FROM card_queue WHERE card_id = ? AND status = 'pending'").get(cardId) as { position: number } | undefined;
      if (!row) throw new Error("대기열에서 현재 카드를 찾을 수 없습니다.");
      this.db.prepare("UPDATE card_queue SET status = 'discarded' WHERE position > ? AND status = 'pending'").run(row.position);
      this.db.prepare("UPDATE card_queue SET status = ? WHERE card_id = ?").run(knownCheck ? "checking" : "studied", cardId);
      let position = (this.db.prepare("SELECT COALESCE(max(position), 0) AS position FROM card_queue").get() as { position: number }).position;
      for (const card of cards) {
        this.db.prepare(`INSERT INTO card (id, incident_id, title, reason, explanation, example, question, rubric_json, model_answer, task_text, source_path, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(card.id, card.incident_id, card.title, card.reason, card.explanation,
          card.example, card.question, card.rubric_json, card.model_answer, card.task_text ?? null, card.source_path, now);
        this.db.prepare("INSERT INTO card_queue (card_id, position, batch_id) VALUES (?, ?, ?)").run(card.id, ++position, batchId);
      }
      if (knownCheck && cards[0]) this.db.prepare("INSERT INTO known_check (check_card_id, original_card_id) VALUES (?, ?)").run(cards[0].id, cardId);
      this.db.exec("COMMIT");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  completeQueueCard(cardId: string): void {
    this.db.prepare("UPDATE card_queue SET status = 'studied' WHERE card_id = ? AND status = 'pending'").run(cardId);
  }

  getKnownCheck(cardId: string): { status: string; original_card_id: string } | undefined {
    return this.db.prepare("SELECT status, original_card_id FROM known_check WHERE check_card_id = ?")
      .get(cardId) as { status: string; original_card_id: string } | undefined;
  }

  getReviewSchedule(cardId: string): { interval_index: number; due_at: string; last_answer_id: number } | undefined {
    return this.db.prepare("SELECT interval_index, due_at, last_answer_id FROM review_schedule WHERE card_id = ?")
      .get(cardId) as { interval_index: number; due_at: string; last_answer_id: number } | undefined;
  }

  dueReviews(now: string): Array<{ card_id: string; title: string; question: string; rubric_json: string; model_answer: string; due_at: string }> {
    return this.db.prepare(`SELECT schedule.card_id, card.title, card.question, card.rubric_json, card.model_answer, schedule.due_at
      FROM review_schedule schedule JOIN card ON card.id = schedule.card_id
      JOIN incident ON incident.id = card.incident_id
      WHERE schedule.due_at <= ? AND incident.superseded_at IS NULL
      ORDER BY schedule.due_at`).all(now) as unknown as Array<{ card_id: string; title: string; question: string; rubric_json: string; model_answer: string; due_at: string }>;
  }

  saveReviewAnswer(cardId: string, answer: string, now: string): number | null {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const due = this.db.prepare(`SELECT 1 FROM review_schedule WHERE card_id = ? AND due_at <= ?
        AND NOT EXISTS (SELECT 1 FROM review_attempt attempt JOIN answer ON answer.id = attempt.answer_id
          WHERE attempt.card_id = ? AND attempt.status = 'pending' AND answer.evaluation_status = 'pending')`).get(cardId, now, cardId);
      if (!due) { this.db.exec("COMMIT"); return null; }
      const id = this.saveAnswer(cardId, answer, now);
      this.db.prepare("INSERT INTO review_attempt (answer_id, card_id) VALUES (?, ?)").run(id, cardId);
      this.db.exec("COMMIT");
      return id;
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  getReviewAttempt(answerId: number): { card_id: string; status: string } | undefined {
    return this.db.prepare("SELECT card_id, status FROM review_attempt WHERE answer_id = ?").get(answerId) as { card_id: string; status: string } | undefined;
  }

  finishReview(answerId: number, passed: boolean, now: string): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const attempt = this.getReviewAttempt(answerId);
      if (!attempt || attempt.status !== "pending") { this.db.exec("COMMIT"); return; }
      const schedule = this.getReviewSchedule(attempt.card_id);
      if (schedule && schedule.due_at <= now) {
        const index = nextReviewIntervalIndex(schedule.interval_index, passed);
        this.db.prepare("UPDATE review_schedule SET interval_index = ?, due_at = ?, last_answer_id = ? WHERE card_id = ?")
          .run(index, reviewDueAt(now, index), answerId, attempt.card_id);
      }
      this.db.prepare("UPDATE review_attempt SET status = ? WHERE answer_id = ?").run(passed ? "passed" : "failed", answerId);
      this.db.exec("COMMIT");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  finishKnownCheck(answerId: number, passed: boolean, now: string): void {
    const answer = this.getAnswer(answerId);
    if (!answer) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const check = this.getKnownCheck(answer.card_id);
      if (!check || check.status !== "pending") { this.db.exec("COMMIT"); return; }
      this.db.prepare("UPDATE known_check SET status = ?, answer_id = ? WHERE check_card_id = ?")
        .run(passed ? "passed" : "failed", answerId, answer.card_id);
      this.db.prepare("UPDATE card_queue SET status = ? WHERE card_id = ? AND status = 'checking'")
        .run(passed ? "studied" : "pending", check.original_card_id);
      this.db.prepare("UPDATE card_queue SET status = ? WHERE card_id = ? AND status = 'pending'")
        .run(passed ? "studied" : "discarded", answer.card_id);
      if (passed) this.db.prepare(`INSERT INTO review_schedule (card_id, interval_index, due_at, last_answer_id)
        VALUES (?, ?, ?, ?) ON CONFLICT(card_id) DO UPDATE SET interval_index = excluded.interval_index,
        due_at = excluded.due_at, last_answer_id = excluded.last_answer_id`)
        .run(check.original_card_id, KNOWN_CHECK_FIRST_INTERVAL_INDEX, reviewDueAt(now, KNOWN_CHECK_FIRST_INTERVAL_INDEX), answerId);
      this.db.exec("COMMIT");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  getCard(id: string): CardRow | undefined {
    return this.db.prepare("SELECT * FROM card WHERE id = ?").get(id) as unknown as CardRow | undefined;
  }

  saveAnswer(cardId: string, answer: string, now: string): number {
    const result = this.db.prepare("INSERT INTO answer (card_id, answer, created_at) VALUES (?, ?, ?)").run(cardId, answer, now);
    return Number(result.lastInsertRowid);
  }

  answerIdForClient(clientId: string): number | undefined {
    const row = this.db.prepare("SELECT answer_id FROM answer_client WHERE client_id = ?").get(clientId) as { answer_id: number } | undefined;
    return row?.answer_id;
  }

  /**
   * 폰이 오프라인에서 쓴 답을 clientId와 함께 저장한다. 같은 clientId로 다시 오면 새로 만들지 않고 처음 id를 돌려준다
   * (응답만 놓쳐 다시 보낸 경우 중복 저장 방지).
   */
  saveClientAnswer(clientId: string, cardId: string, answer: string, now: string): { id: number; created: boolean } {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const prev = this.db.prepare("SELECT answer_id FROM answer_client WHERE client_id = ?").get(clientId) as { answer_id: number } | undefined;
      if (prev) { this.db.exec("COMMIT"); return { id: prev.answer_id, created: false }; }
      const id = this.saveAnswer(cardId, answer, now);
      this.db.prepare("INSERT INTO answer_client (client_id, answer_id) VALUES (?, ?)").run(clientId, id);
      this.db.exec("COMMIT");
      return { id, created: true };
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  getAnswer(id: number): AnswerRow | undefined {
    return this.db.prepare("SELECT * FROM answer WHERE id = ?").get(id) as unknown as AnswerRow | undefined;
  }

  chooseTask(answerId: number, now: string): boolean {
    const answer = this.getAnswer(answerId);
    const card = answer && this.getCard(answer.card_id);
    if (!answer || !card?.task_text?.trim() || this.getReviewAttempt(answerId)) return false;
    return this.db.prepare("INSERT OR IGNORE INTO action_task (card_id, answer_id, text, created_at) VALUES (?, ?, ?, ?)")
      .run(card.id, answerId, card.task_text, now).changes > 0;
  }

  pendingTasks(): Array<{ id: number; card_id: string; title: string; text: string; created_at: string }> {
    return this.db.prepare(`SELECT task.id, task.card_id, card.title, task.text, task.created_at FROM action_task task
      JOIN card ON card.id = task.card_id WHERE task.status = 'pending' ORDER BY task.created_at, task.id`)
      .all() as unknown as Array<{ id: number; card_id: string; title: string; text: string; created_at: string }>;
  }

  followUpTask(id: number, status: "done" | "not_done" | "skipped", result: string | null, now: string): boolean {
    return this.db.prepare("UPDATE action_task SET status = ?, result = ?, followed_at = ? WHERE id = ? AND status = 'pending'")
      .run(status, result, now, id).changes > 0;
  }

  setEvaluation(id: number, evaluation: string | null): void {
    this.db.prepare("UPDATE answer SET evaluation_json = ?, evaluation_status = ? WHERE id = ?")
      .run(evaluation, evaluation === null ? "failed" : "done", id);
  }

  setFeedback(id: number, feedback: string, note: string | null): void {
    this.db.prepare("UPDATE answer SET feedback = ?, feedback_note = ? WHERE id = ?")
      .run(feedback, note, id);
  }

  createFeedback(id: number, feedback: string, note: string | null, followUp: boolean, reason: string | null): boolean {
    const result = this.db.prepare("UPDATE answer SET feedback = ?, feedback_note = ? WHERE id = ? AND feedback IS NULL")
      .run(feedback, note, id);
    if (result.changes === 0) return false;
    if (followUp) this.db.prepare("INSERT INTO feedback_follow_up (answer_id, status, reason) VALUES (?, 'pending', ?)").run(id, reason);
    return true;
  }

  getFollowUp(id: number): FollowUpRow | undefined {
    return this.db.prepare("SELECT * FROM feedback_follow_up WHERE answer_id = ?").get(id) as unknown as FollowUpRow | undefined;
  }

  finishFollowUp(id: number, status: FollowUpRow["status"], cardId: string | null, reason: string | null): void {
    this.db.prepare("UPDATE feedback_follow_up SET status = ?, card_id = ?, reason = COALESCE(reason, ?) WHERE answer_id = ?")
      .run(status, cardId, reason, id);
  }

  retryFollowUp(id: number): boolean {
    return this.db.prepare("UPDATE feedback_follow_up SET status = 'pending', card_id = NULL WHERE answer_id = ? AND status IN ('deferred', 'failed')")
      .run(id).changes > 0;
  }

  createAppeal(id: number, reason: string): boolean {
    const result = this.db.prepare("INSERT OR IGNORE INTO evaluation_appeal (answer_id, reason) VALUES (?, ?)").run(id, reason);
    return result.changes > 0;
  }

  getAppeal(id: number): AppealRow | undefined {
    return this.db.prepare("SELECT * FROM evaluation_appeal WHERE answer_id = ?").get(id) as unknown as AppealRow | undefined;
  }

  finishAppeal(id: number, status: AppealRow["status"], evaluation: string | null): void {
    this.db.prepare("UPDATE evaluation_appeal SET status = ?, evaluation_json = ? WHERE answer_id = ?")
      .run(status, evaluation, id);
  }

  retryAppeal(id: number): boolean {
    return this.db.prepare("UPDATE evaluation_appeal SET status = 'pending', evaluation_json = NULL WHERE answer_id = ? AND status IN ('deferred', 'failed')")
      .run(id).changes > 0;
  }
}
