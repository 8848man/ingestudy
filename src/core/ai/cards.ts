import { createHash } from "node:crypto";
import type { IncidentRow, Store } from "../db/store.js";
import type { LearningWorker } from "./worker.js";
import { INCIDENT_BATCH_SIZE, INCIDENT_QUOTE_LENGTH, parseBatch } from "./batch.js";

export interface CardDraft {
  title: string;
  reason: string;
  explanation: string;
  example: string;
  question: string;
  rubric: string[];
  modelAnswer: string;
  task?: string;
}

export interface Evaluation {
  criteria: Array<{ criterion: string; status: "충족" | "부분" | "미충족"; evidence: string }>;
}

function parseObject(output: string): Record<string, unknown> {
  const value: unknown = JSON.parse(output.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("AI 응답이 객체가 아닙니다.");
  return value as Record<string, unknown>;
}

export function parseCard(output: string): CardDraft {
  const v = parseObject(output);
  const fields = ["title", "reason", "explanation", "example", "question", "modelAnswer"] as const;
  for (const key of fields) if (typeof v[key] !== "string" || !v[key].trim()) throw new Error(`카드 ${key}가 비었습니다.`);
  if (!Array.isArray(v.rubric) || v.rubric.length < 2 || v.rubric.length > 4 || v.rubric.some((x) => typeof x !== "string" || !x.trim())) {
    throw new Error("평가 기준표는 2~4개 문장이어야 합니다.");
  }
  if (v.task !== undefined && (typeof v.task !== "string" || v.task.length > 500)) throw new Error("실행 task가 올바르지 않습니다.");
  return v as unknown as CardDraft;
}

export function parseCardSet(output: string): CardDraft[] {
  const value: unknown = JSON.parse(output.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  if (!Array.isArray(value)) return [parseCard(output)];
  if (value.length < 1 || value.length > 7) throw new Error("카드 세트는 1~7장이어야 합니다.");
  return value.map((item) => parseCard(JSON.stringify(item)));
}

export function parseEvaluation(output: string, rubric: string[]): Evaluation {
  const v = parseObject(output);
  if (!Array.isArray(v.criteria) || v.criteria.length !== rubric.length) throw new Error("평가 항목 수가 기준표와 다릅니다.");
  for (let i = 0; i < rubric.length; i++) {
    const item = v.criteria[i];
    if (typeof item !== "object" || item === null || item.criterion !== rubric[i] || !["충족", "부분", "미충족"].includes(item.status) || typeof item.evidence !== "string" || !item.evidence.trim()) {
      throw new Error("평가 기준 또는 근거가 올바르지 않습니다.");
    }
  }
  return v as unknown as Evaluation;
}

function cardId(incidentId: string): string {
  return createHash("sha256").update(incidentId).digest("hex").slice(0, 24);
}

/** 반복된 막힘을 먼저, 그다음 최근 7일 막힘을 고른다. 서로 다른 출처만 반복으로 센다. */
export function incidentPriority(incident: IncidentRow, incidents: IncidentRow[], now: Date): number {
  if (incident.issue_id && new Set(incidents.filter((item) => item.issue_id === incident.issue_id).map((item) => item.source_id)).size >= 2) return 2;
  if (incident.occurred_on && Date.parse(incident.occurred_on) >= now.getTime() - 7 * 86_400_000) return 1;
  return 0;
}

export async function generateCards(store: Store, worker: LearningWorker, maxCards = 6, shouldStop: () => boolean = () => false, onProgress: () => void = () => {}): Promise<{ generated: number; failed: number; deferred: number }> {
  const incidents = store.activeIncidents();
  const now = new Date();
  const candidates = incidents.filter((i) =>
    (i.category === "concept_gap" || i.category === "tool_usage") && !store.cardForIncident(i.id))
    .sort((a, b) => incidentPriority(b, incidents, now) - incidentPriority(a, incidents, now)
      || (b.occurred_on ?? "").localeCompare(a.occurred_on ?? "") || a.id.localeCompare(b.id));
  let generated = 0;
  let failed = 0;
  let deferred = 0;
  const available = Math.max(0, maxCards - store.activeCards().length);
  // 대기열이 꽉 찼어도 반복 막힘 한 건은 끼워 넣고 뒤쪽 한 장을 내린다.
  const selected = candidates.slice(0, available || (candidates[0] && incidentPriority(candidates[0], incidents, now) === 2 ? 1 : 0));
  for (let i = 0; i < selected.length; i += INCIDENT_BATCH_SIZE) {
    if (shouldStop()) break;
    const batch = selected.slice(i, i + INCIDENT_BATCH_SIZE);
    const prompt = `각 막힘에서 학습 카드 1장을 만드세요. 확인되지 않은 사실은 단정하지 말고, 제공된 근거 밖의 구체적 프로젝트 정보는 만들지 마세요. 입력 id를 그대로 사용해 JSON 배열만 출력하세요. 각 항목의 키: id, title, reason, explanation, example, question, rubric(문자열 2~4개), modelAnswer, task. task는 다음 실제 작업 세션에서 해 볼 작은 행동 1개입니다. 모든 입력에 한 항목씩 답하세요. question은 새로운 상황에 적용하는 서술형 문제로, modelAnswer는 rubric의 모든 요소를 충족하게 하세요.\n막힘: ${JSON.stringify(batch.map((incident) => ({ id: incident.id, category: incident.category, quote: incident.quote.slice(0, INCIDENT_QUOTE_LENGTH) })))}`;
    let parsed: Map<string, CardDraft> | undefined;
    const result = await worker.run({ kind: "generate_set", trigger: "batch", prompt }, (output) => {
      const allowed = new Set(batch.map((incident) => incident.id));
      const cards = new Map<string, CardDraft>();
      for (const item of parseBatch(output)) {
        if (typeof item !== "object" || item === null || Array.isArray(item)) throw new Error("카드 항목이 객체가 아닙니다.");
        const id = (item as Record<string, unknown>).id;
        if (typeof id !== "string" || !allowed.has(id) || cards.has(id)) throw new Error("카드 id가 누락·중복되거나 입력에 없습니다.");
        cards.set(id, parseCard(JSON.stringify(item)));
      }
      if (cards.size !== batch.length) throw new Error("일부 막힘의 카드가 누락됐습니다.");
      parsed = cards;
    });
    if (result.error?.code === "limit") { deferred = selected.length - i; break; }
    if (!result.ok || !parsed) { failed += batch.length; for (const _ of batch) onProgress(); continue; }
    for (const incident of [...batch].reverse()) {
      const card = parsed.get(incident.id)!;
      try {
        const priority = incidentPriority(incident, incidents, now) > 0;
        store.saveCard({ id: cardId(incident.id), incident_id: incident.id, title: card.title, reason: card.reason,
          explanation: card.explanation, example: card.example, question: card.question,
          rubric_json: JSON.stringify(card.rubric), model_answer: card.modelAnswer, task_text: card.task ?? null, source_path: incident.source_path }, new Date().toISOString(), priority, maxCards);
        generated++;
      } catch { failed++; }
      onProgress();
    }
  }
  return { generated, failed, deferred };
}

export async function evaluateAnswer(store: Store, worker: LearningWorker, answerId: number): Promise<void> {
  const answer = store.getAnswer(answerId);
  if (!answer) return;
  const card = store.getCard(answer.card_id);
  if (!card) return;
  const rubric = JSON.parse(card.rubric_json) as string[];
  const prompt = `서술형 답을 평가 기준표 그대로 평가하세요. JSON 객체만 출력하세요: {"criteria":[{"criterion":"기준표 문장 그대로","status":"충족|부분|미충족","evidence":"답안의 구체적 근거"}]}. 항목 순서와 문장을 유지하고 답에 없는 내용을 충족으로 판단하지 마세요.\n문제: ${card.question}\n기준표: ${JSON.stringify(rubric)}\n모범 답안: ${card.model_answer}\n사용자 답안: ${answer.answer.slice(0, 4000)}`;
  const result = await worker.run({ kind: "evaluate", trigger: "feedback", prompt });
  try {
    const evaluation = result.ok && result.output ? parseEvaluation(result.output, rubric) : null;
    store.setEvaluation(answerId, evaluation ? JSON.stringify(evaluation) : null);
    if (evaluation && store.getKnownCheck(answer.card_id)) {
      store.finishKnownCheck(answerId, evaluation.criteria.every((item) => item.status === "충족"), new Date().toISOString());
    }
      if (evaluation && store.getReviewAttempt(answerId)) {
        store.finishReview(answerId, evaluation.criteria.every((item) => item.status === "충족"), new Date().toISOString());
      }
  } catch { store.setEvaluation(answerId, null); }
}

/** 원래 카드와 판정은 보존하고, 피드백을 반영해 대기열의 뒤쪽 세트를 교체한다. */
export async function generateFollowUp(store: Store, worker: LearningWorker, answerId: number): Promise<void> {
  const answer = store.getAnswer(answerId);
  const card = answer && store.getCard(answer.card_id);
  if (!answer || !card || !store.getFollowUp(answerId)) return;
  const feedback = answer.feedback ?? "";
  const direction = feedback === "어려움" ? "같은 개념을 더 쉬운 설명과 새 예시로 설명하거나 선행 개념으로 내려가세요."
    : feedback === "쉬움" ? "같은 개념의 다음 난이도 적용 문제를 내세요."
    : feedback === "이미 앎" ? "기존 설명을 반복하지 말고 이해 확인용 새 적용 문제 한 개를 내세요."
    : "주제가 안 맞음이면 같은 근거에서 더 적절한 학습 주제를 고르고, 설명이 별로이면 설명 방식과 예시를 바꾸세요.";
  const remaining = store.activeCards().filter((item) => item.id !== card.id).slice(0, 6);
  const prompt = `학습 피드백을 반영해 다음 카드 세트 5~7장을 JSON 배열로 만드세요. 각 객체의 키: title, reason, explanation, example, question, rubric(문자열 2~4개), modelAnswer, task. task는 다음 실제 작업 세션에서 해 볼 작은 행동 1개입니다. 근거에 없는 프로젝트 사실을 만들지 마세요. ${direction}\n기존 카드: ${JSON.stringify({ title: card.title, explanation: card.explanation, question: card.question })}\n뒤쪽 대기열의 학습 주제: ${JSON.stringify(remaining.map((item) => item.title))}\n피드백: ${feedback}\n도움 안 됨 이유: ${store.getFollowUp(answerId)?.reason ?? "없음"}\n메모: ${answer.feedback_note ?? "없음"}\n평가: ${answer.evaluation_json ?? "없음"}`;
  const result = await worker.run({ kind: "generate_set", trigger: "feedback", prompt });
  if (!result.ok || !result.output) {
    store.finishFollowUp(answerId, result.error?.code === "limit" ? "deferred" : "failed", null, result.error?.message ?? "후속 카드를 만들 수 없습니다.");
    return;
  }
  try {
    const drafts = parseCardSet(result.output);
    const cards = drafts.map((draft, index) => ({
      id: createHash("sha256").update(`follow-up:${answerId}:${index}`).digest("hex").slice(0, 24),
      incident_id: card.incident_id, title: draft.title, reason: draft.reason, explanation: draft.explanation,
      example: draft.example, question: draft.question, rubric_json: JSON.stringify(draft.rubric),
      model_answer: draft.modelAnswer, task_text: draft.task ?? null, source_path: card.source_path,
    }));
    store.replaceQueueAfter(card.id, cards, `feedback:${answerId}`, new Date().toISOString(), feedback === "이미 앎");
    store.finishFollowUp(answerId, "ready", cards[0]!.id, null);
  } catch {
    store.finishFollowUp(answerId, "failed", null, "후속 카드 형식이 올바르지 않습니다.");
  }
}

/** 이의 원문과 최초 평가를 보존한 채 독립된 재평가를 기록한다. */
export async function reviewAppeal(store: Store, worker: LearningWorker, answerId: number): Promise<void> {
  const answer = store.getAnswer(answerId);
  const card = answer && store.getCard(answer.card_id);
  const appeal = store.getAppeal(answerId);
  if (!answer || !card || !appeal) return;
  const rubric = JSON.parse(card.rubric_json) as string[];
  const prompt = `평가 이의를 검토하세요. 기존 판정에 구속되지 말고 답안과 기준표만으로 재평가하세요. 이의 이유가 타당한지도 살피되 답안에 없는 내용은 충족으로 판단하지 마세요. JSON 객체만 출력하세요: {"criteria":[{"criterion":"기준표 문장 그대로","status":"충족|부분|미충족","evidence":"답안의 구체적 근거"}]}.\n문제: ${card.question}\n기준표: ${JSON.stringify(rubric)}\n모범 답안: ${card.model_answer}\n답안: ${answer.answer.slice(0, 4000)}\n최초 평가: ${answer.evaluation_json}\n이의 이유: ${appeal.reason}`;
  const result = await worker.run({ kind: "evaluate", trigger: "feedback", prompt });
  if (!result.ok || !result.output) {
    store.finishAppeal(answerId, result.error?.code === "limit" ? "deferred" : "failed", null);
    return;
  }
  try { store.finishAppeal(answerId, "done", JSON.stringify(parseEvaluation(result.output, rubric))); }
  catch { store.finishAppeal(answerId, "failed", null); }
}
