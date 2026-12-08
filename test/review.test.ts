import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { Store } from "../src/core/db/store.js";
import { createServer } from "../src/server/app.js";
import { REVIEW_INTERVAL_DAYS } from "../src/core/reviewSchedule.js";
import { LearningWorker } from "../src/core/ai/worker.js";
import { evaluateAnswer } from "../src/core/ai/cards.js";
import type { AiRunner } from "../src/core/ai/runner.js";

function reviewStore(): Store {
  const store = new Store();
  const now = "2026-12-08T00:00:00.000Z";
  const source = store.upsertSource({ path: "projects/sample.md", mtimeMs: 1, size: 1, sha256: "synthetic" }, now);
  store.replaceIncidents(source, "projects/sample.md", [{ id: "incident", kind: "work_note_blocked", projectSlug: "sample", month: "2026-12", occurredOn: null, issueId: null, quote: "합성 기록", links: [] }], now);
  store.saveCard({ id: "review-card", incident_id: "incident", title: "합성 복습", reason: "합성 이유", explanation: "합성 설명", example: "합성 예시", question: "어떻게 적용할까?", rubric_json: JSON.stringify(["원인을 찾는다", "재발을 막는다"]), model_answer: "원인을 찾고 재발을 막는다", source_path: "projects/sample.md" }, now);
  store.db.prepare("INSERT INTO review_schedule (card_id, interval_index, due_at, last_answer_id) VALUES (?, ?, ?, ?)")
    .run("review-card", 1, "2026-12-07T00:00:00.000Z", store.saveAnswer("review-card", "합성 초기 답", now));
  return store;
}

describe("만기 복습", () => {
  it("AI 평가 결과로 복습 일정을 갱신한다", async () => {
    const store = reviewStore();
    try {
      const id = store.saveReviewAnswer("review-card", "합성 답", "2026-12-08T00:00:00.000Z")!;
      const runner: AiRunner = { name: "fake-cli", async run() {
        return { ok: true, tool: "fake-cli", durationMs: 1, output: JSON.stringify({ criteria: [
          { criterion: "원인을 찾는다", status: "충족", evidence: "합성 근거" },
          { criterion: "재발을 막는다", status: "충족", evidence: "합성 근거" },
        ] }) };
      } };
      await evaluateAnswer(store, new LearningWorker(store, runner, 10), id);
      expect(store.getReviewAttempt(id)?.status).toBe("passed");
      expect(store.getReviewSchedule("review-card")?.interval_index).toBe(2);
    } finally { store.close(); }
  });

  it("통과하면 다음 간격으로, 미통과하면 하루 간격으로 옮기고 중복 갱신을 막는다", () => {
    const store = reviewStore();
    try {
      const now = "2026-12-08T00:00:00.000Z";
      const first = store.saveReviewAnswer("review-card", "합성 답", now)!;
      expect(store.saveReviewAnswer("review-card", "중복 답", now)).toBeNull();
      store.finishReview(first, true, now);
      store.finishReview(first, false, now);
      expect(store.getReviewSchedule("review-card")).toEqual({ interval_index: 2, due_at: "2026-12-15T00:00:00.000Z", last_answer_id: first });
      expect(REVIEW_INTERVAL_DAYS[2]).toBe(7);
      expect(store.saveReviewAnswer("review-card", "이른 답", now)).toBeNull();
      const second = store.saveReviewAnswer("review-card", "합성 오답", "2026-12-15T00:00:00.000Z")!;
      store.finishReview(second, false, "2026-12-15T00:00:00.000Z");
      expect(store.getReviewSchedule("review-card")).toEqual({ interval_index: 0, due_at: "2026-12-16T00:00:00.000Z", last_answer_id: second });
    } finally { store.close(); }
  });

  it("API가 만기 문제와 모범 답안을 보여 주고 답안을 받는다", async () => {
    const store = reviewStore();
    const server = createServer({ store, webDir: null, vaultConfigured: true });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const due = await (await fetch(`${base}/api/reviews/due`)).json() as { reviews: Array<{ modelAnswer: string }> };
      expect(due.reviews[0]?.modelAnswer).toBe("원인을 찾고 재발을 막는다");
      const response = await fetch(`${base}/api/reviews/review-card/answer`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answer: "합성 답" }) });
      expect(response.status).toBe(202);
      const id = ((await response.json()) as { id: number }).id;
      expect(store.getReviewAttempt(id)?.status).toBe("pending");
      expect(store.getAnswer(id)?.evaluation_status).toBe("failed");
      expect((await fetch(`${base}/api/reviews/review-card/answer`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answer: "재시도 답" }) })).status).toBe(202);
    } finally { server.close(); store.close(); }
  });
});
