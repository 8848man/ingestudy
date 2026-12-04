import { createHash } from "node:crypto";
import type { Store, IncidentRow } from "../db/store.js";
import type { LearningWorker } from "./worker.js";

export interface CardDraft {
  title: string;
  reason: string;
  explanation: string;
  example: string;
  question: string;
  rubric: string[];
  modelAnswer: string;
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
  return v as unknown as CardDraft;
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

export async function generateCards(store: Store, worker: LearningWorker): Promise<{ generated: number; failed: number; deferred: number }> {
  const candidates = store.activeIncidents().filter((i) =>
    (i.category === "concept_gap" || i.category === "tool_usage") && !store.cardForIncident(i.id));
  let generated = 0;
  let failed = 0;
  let deferred = 0;
  for (let i = 0; i < candidates.length; i++) {
    const incident: IncidentRow = candidates[i]!;
    const prompt = `다음 막힘에서 학습 카드 1장을 만드세요. 확인되지 않은 사실은 단정하지 말고, 제공된 근거 밖의 구체적 프로젝트 정보는 만들지 마세요. JSON 객체만 출력하세요. 키: title, reason, explanation, example, question, rubric(문자열 2~4개), modelAnswer. question은 새로운 상황에 적용하는 서술형 문제로, modelAnswer는 rubric의 모든 요소를 충족하게 하세요.\n분류: ${incident.category}\n막힘: ${incident.quote.slice(0, 2000)}`;
    const result = await worker.run({ kind: "generate_set", trigger: "batch", prompt });
    if (result.error?.code === "limit") { deferred = candidates.length - i; break; }
    if (!result.ok || !result.output) { failed++; continue; }
    try {
      const card = parseCard(result.output);
      store.saveCard({ id: cardId(incident.id), incident_id: incident.id, title: card.title, reason: card.reason,
        explanation: card.explanation, example: card.example, question: card.question,
        rubric_json: JSON.stringify(card.rubric), model_answer: card.modelAnswer, source_path: incident.source_path }, new Date().toISOString());
      generated++;
    } catch { failed++; }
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
    store.setEvaluation(answerId, result.ok && result.output ? JSON.stringify(parseEvaluation(result.output, rubric)) : null);
  } catch { store.setEvaluation(answerId, null); }
}
