import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { Store, type IncidentRow } from "../src/core/db/store.js";
import { ingestIncidents } from "../src/core/pipeline.js";
import { FsVaultReader } from "../src/core/vault/reader.js";
import { LearningWorker } from "../src/core/ai/worker.js";
import { evaluateAnswer, generateCards, generateFollowUp, incidentPriority, parseCard, parseCardSet } from "../src/core/ai/cards.js";
import { REVIEW_INTERVAL_DAYS } from "../src/core/reviewSchedule.js";
import type { AiRunner } from "../src/core/ai/runner.js";
import { createServer } from "../src/server/app.js";
import { copyFixtureVault } from "./helpers.js";

const draft = { title: "합성 카드", reason: "합성 문제에서 막혔다", explanation: "두 단계를 확인한다", example: "예시 상황", question: "새 상황에 어떻게 적용할까?", rubric: ["원인을 찾는다", "재발을 막는다"], modelAnswer: "원인을 찾고 재발을 막는다", task: "다음 합성 작업에서 원인 두 가지를 기록한다" };

it("반복된 사건을 최근 단일 사건보다 먼저 두고 대기열 뒤쪽만 내린다", async () => {
  const now = new Date("2026-12-08T00:00:00Z");
  const old = { id: "old", issue_id: "repeat", source_id: 1, occurred_on: "2026-11-01" } as IncidentRow;
  const repeated = { id: "repeat", issue_id: "repeat", source_id: 2, occurred_on: "2026-11-02" } as IncidentRow;
  const recent = { id: "recent", issue_id: null, source_id: 3, occurred_on: "2026-12-07" } as IncidentRow;
  expect(incidentPriority(repeated, [old, repeated, recent], now)).toBe(2);
  expect(incidentPriority(recent, [old, repeated, recent], now)).toBe(1);
  const fixture = copyFixtureVault();
  const store = new Store();
  try {
    await ingestIncidents(new FsVaultReader(fixture.root), store);
    const incident = store.activeIncidents()[0]!;
    const base = { incident_id: incident.id, ...draft, rubric_json: JSON.stringify(draft.rubric), model_answer: draft.modelAnswer,
      task_text: draft.task, source_path: incident.source_path };
    const card = (id: string) => ({ id, incident_id: base.incident_id, title: id, reason: base.reason, explanation: base.explanation,
      example: base.example, question: base.question, rubric_json: base.rubric_json, model_answer: base.model_answer,
      task_text: base.task_text, source_path: base.source_path });
    store.saveCard(card("first"), now.toISOString());
    store.saveCard(card("tail"), now.toISOString());
    store.saveCard(card("urgent"), now.toISOString(), true, 2);
    expect(store.activeCards().map((item) => item.id)).toEqual(["urgent", "first"]);
    expect(store.getCard("tail")).toBeDefined();
  } finally { store.close(); fixture.cleanup(); }
});

it("카드 두 장을 한 번 호출해 만들고 불완전한 응답은 저장하지 않는다", async () => {
  const fixture = copyFixtureVault();
  const store = new Store();
  try {
    await ingestIncidents(new FsVaultReader(fixture.root), store);
    const incidents = store.activeIncidents().slice(0, 2);
    for (const incident of incidents) store.setIncidentCategory(incident.id, "concept_gap", 0.9, new Date().toISOString());
    let calls = 0;
    let complete = false;
    const runner: AiRunner = { name: "fake-cli", async run(req) {
      calls++;
      const ids = [...req.prompt.matchAll(/"id":"([^"]+)"/g)].map((match) => match[1]);
      return { ok: true, tool: "fake-cli", durationMs: 1, output: JSON.stringify((complete ? ids : ids.slice(0, 1)).map((id) => ({ ...draft, id }))) };
    } };
    const worker = new LearningWorker(store, runner, 10);
    expect(await generateCards(store, worker, 2)).toEqual({ generated: 0, failed: 2, deferred: 0 });
    expect(store.activeCards()).toHaveLength(0);
    expect(store.allJobs()[0]?.status).toBe("failed");
    complete = true;
    expect(await generateCards(store, worker, 2)).toEqual({ generated: 2, failed: 0, deferred: 0 });
    expect(calls).toBe(2);
    expect(store.activeCards()).toHaveLength(2);
  } finally { store.close(); fixture.cleanup(); }
});

describe("카드와 평가", () => {
  it.each([true, false])("이미 앎 확인 문제 판정이 %s일 때 학습 상태와 복습 일정을 연결한다", async (passes) => {
    const fixture = copyFixtureVault();
    const store = new Store();
    try {
      await ingestIncidents(new FsVaultReader(fixture.root), store);
      const incident = store.activeIncidents()[0]!;
      const now = new Date().toISOString();
      store.saveCard({ id: "original", incident_id: incident.id, title: draft.title, reason: draft.reason,
        explanation: draft.explanation, example: draft.example, question: draft.question,
        rubric_json: JSON.stringify(draft.rubric), model_answer: draft.modelAnswer, source_path: incident.source_path }, now);
      const originalAnswer = store.saveAnswer("original", "합성 답", now);
      store.createFeedback(originalAnswer, "이미 앎", null, true, null);
      const runner: AiRunner = { name: "fake-cli", async run(req) {
        return { ok: true, tool: "fake-cli", durationMs: 1, output: req.kind === "generate_set"
          ? JSON.stringify({ ...draft, title: "합성 확인 문제" })
          : JSON.stringify({ criteria: draft.rubric.map((criterion) => ({ criterion, status: passes ? "충족" : "부분", evidence: "합성 근거" })) }) };
      } };
      const worker = new LearningWorker(store, runner, 10);
      await generateFollowUp(store, worker, originalAnswer);
      const checkCard = store.activeCards()[0]!;
      expect(store.getKnownCheck(checkCard.id)?.status).toBe("pending");
      expect(store.activeCards().some((card) => card.id === "original")).toBe(false);
      const checkAnswer = store.saveAnswer(checkCard.id, "합성 확인 답", now);
      await evaluateAnswer(store, worker, checkAnswer);
      expect(store.getKnownCheck(checkCard.id)?.status).toBe(passes ? "passed" : "failed");
      expect(store.activeCards().some((card) => card.id === "original")).toBe(!passes);
      const schedule = store.getReviewSchedule("original");
      expect(!!schedule).toBe(passes);
      if (schedule) {
        expect(REVIEW_INTERVAL_DAYS[schedule.interval_index]).toBe(3);
        expect(schedule.last_answer_id).toBe(checkAnswer);
        expect(new Date(schedule.due_at).getTime() - Date.now()).toBeGreaterThan(2 * 86_400_000);
        expect(store.dueReviews(new Date().toISOString())).toHaveLength(0);
        expect(store.dueReviews(schedule.due_at).map((review) => review.card_id)).toEqual(["original"]);
      }
    } finally { store.close(); fixture.cleanup(); }
  });

  it("필수 필드와 2~4개 평가 기준을 검증한다", () => {
    expect(parseCard(JSON.stringify(draft))).toEqual(draft);
    expect(() => parseCard(JSON.stringify({ ...draft, rubric: ["하나"] }))).toThrow();
  });

  it("피드백 뒤쪽 대기열만 새 세트로 교체하고 이전 카드는 보존한다", async () => {
    const fixture = copyFixtureVault();
    const store = new Store();
    try {
      await ingestIncidents(new FsVaultReader(fixture.root), store);
      const incident = store.activeIncidents()[0]!;
      store.setIncidentCategory(incident.id, "concept_gap", 0.9, new Date().toISOString());
      const now = new Date().toISOString();
      const base = { incident_id: incident.id, reason: draft.reason, explanation: draft.explanation,
        example: draft.example, question: draft.question, rubric_json: JSON.stringify(draft.rubric),
        model_answer: draft.modelAnswer, source_path: incident.source_path };
      store.saveCard({ ...base, id: "first", title: "첫 카드" }, now);
      store.saveCard({ ...base, id: "second", title: "뒤쪽 카드" }, now);
      const answerId = store.saveAnswer("first", "합성 답변", now);
      store.createFeedback(answerId, "어려움", null, true, null);
      const runner: AiRunner = { name: "fake-cli", async run() {
        return { ok: true, tool: "fake-cli", durationMs: 1,
          output: JSON.stringify(Array.from({ length: 5 }, (_, i) => ({ ...draft, title: `새 카드 ${i + 1}` }))) };
      } };
      expect(parseCardSet(JSON.stringify([draft, draft]))).toHaveLength(2);
      await generateFollowUp(store, new LearningWorker(store, runner, 10), answerId);
      expect(store.activeCards().map((card) => card.title)).toEqual(["새 카드 1", "새 카드 2", "새 카드 3", "새 카드 4", "새 카드 5"]);
      expect(store.getCard("first")?.title).toBe("첫 카드");
      expect(store.getCard("second")?.title).toBe("뒤쪽 카드");
      expect(store.getFollowUp(answerId)?.status).toBe("ready");
    } finally { store.close(); fixture.cleanup(); }
  });

  it("합성 사건에서 카드를 만들고 답안·평가·피드백을 저장한다", async () => {
    const fixture = copyFixtureVault();
    const store = new Store();
    let server: ReturnType<typeof createServer> | undefined;
    try {
      await ingestIncidents(new FsVaultReader(fixture.root), store);
      const incident = store.activeIncidents()[0]!;
      store.setIncidentCategory(incident.id, "concept_gap", 0.9, new Date().toISOString());
      const runner: AiRunner = { name: "fake-cli", async run(req) {
        return { ok: true, tool: "fake-cli", durationMs: 1, output: req.kind === "generate_set" ? JSON.stringify(req.trigger === "feedback" ? { ...draft, title: "합성 후속 카드" } : [...req.prompt.matchAll(/"id":"([^"]+)"/g)].map((match) => ({ ...draft, id: match[1] }))) : JSON.stringify({ criteria: [
          { criterion: "원인을 찾는다", status: "충족", evidence: "원인을 제시함" },
          { criterion: "재발을 막는다", status: "부분", evidence: "방지책이 모호함" },
        ] }) };
      } };
      const worker = new LearningWorker(store, runner, 10);
      expect(await generateCards(store, worker)).toEqual({ generated: 1, failed: 0, deferred: 0 });
      expect(await generateCards(store, worker)).toEqual({ generated: 0, failed: 0, deferred: 0 });
      server = createServer({ store, worker, webDir: null, vaultConfigured: true });
      await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const cards = await (await fetch(`${base}/api/cards`)).json() as { cards: Array<{ id: string; rubric: string[] }> };
      expect(cards.cards).toHaveLength(1);
      expect(cards.cards[0]?.rubric).toEqual(draft.rubric);
      const saved = await fetch(`${base}/api/answers`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cardId: cards.cards[0]!.id, answer: "원인을 제시한다" }) });
      expect(saved.status).toBe(202);
      const { id } = await saved.json() as { id: number };
      await viWait(() => store.getAnswer(id)?.evaluation_status === "done");
      expect(cards.cards[0]).toMatchObject({ task: draft.task });
      expect((await fetch(`${base}/api/answers/${id}/task`, { method: "POST" })).status).toBe(201);
      expect((await fetch(`${base}/api/answers/${id}/task`, { method: "POST" })).status).toBe(409);
      const pending = (await (await fetch(`${base}/api/tasks/pending`)).json()) as { tasks: Array<{ id: number; text: string }> };
      expect(pending.tasks[0]?.text).toBe(draft.task);
      expect((await fetch(`${base}/api/tasks/${pending.tasks[0]!.id}/follow-up`, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "done", result: "합성 결과" }) })).status).toBe(200);
      expect(store.pendingTasks()).toHaveLength(0);
      expect(store.getAnswer(id)?.evaluation_json).toContain("재발을 막는다");
      const feedback = await fetch(`${base}/api/answers/${id}/feedback`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ feedback: "어려움", note: "예시 추가" }) });
      expect(feedback.status).toBe(200);
      expect(store.getAnswer(id)?.feedback_note).toBe("예시 추가");
      await viWait(() => store.getFollowUp(id)?.status === "ready");
      expect(store.activeCards()[0]?.title).toBe("합성 후속 카드");
      expect((await fetch(`${base}/api/answers/${id}/feedback`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ feedback: "쉬움" }) })).status).toBe(409);
      const appeal = await fetch(`${base}/api/answers/${id}/appeal`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: "첫 기준은 답안에 포함했다" }) });
      expect(appeal.status).toBe(202);
      await viWait(() => store.getAppeal(id)?.status === "done");
      expect(store.getAppeal(id)?.evaluation_json).toContain("원인을 찾는다");
      expect(store.getAnswer(id)?.evaluation_json).toContain("재발을 막는다");
      expect((await fetch(`${base}/api/answers/${id}/appeal`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: "중복" }) })).status).toBe(409);
      const next = store.activeCards()[0]!;
      const second = await fetch(`${base}/api/answers`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cardId: next.id, answer: "새 답안" }) });
      const secondId = (await second.json() as { id: number }).id;
      expect((await fetch(`${base}/api/answers/${secondId}/feedback`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ feedback: "도움 안 됨" }) })).status).toBe(400);
      expect((await fetch(`${base}/api/answers/${secondId}/feedback`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ feedback: "도움 안 됨", reason: "설명이 별로" }) })).status).toBe(200);
      expect(store.getFollowUp(secondId)?.reason).toBe("설명이 별로");
    } finally { server?.close(); store.close(); fixture.cleanup(); }
  });
});

async function viWait(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("평가 완료 대기 시간 초과");
}
