/**
 * 폰 학습 흐름(docs/ux-flow.md 1.2)의 단계 계산과 표시 문구.
 * 화면 컴포넌트와 분리한 순수 함수라 시험(test/study-flow.test.ts)에서 바로 검증한다.
 */

export interface Card {
  id: string;
  title: string;
  reason: string;
  explanation: string;
  example: string;
  question: string;
  rubric: string[];
  modelAnswer: string;
  task?: string | null;
  sourcePath: string;
  knownCheck?: boolean;
}

export interface Evaluation { criteria: Array<{ criterion: string; status: string; evidence: string }> }

export interface AnswerState {
  id: number;
  evaluationStatus: string;
  evaluation: Evaluation | null;
  feedback: string | null;
  knownCheck?: string | null;
  review?: string | null;
  followUp?: { status: string; card_id: string | null; reason: string | null } | null;
  appeal?: { reason: string; status: string; evaluation: Evaluation | null } | null;
  /** 이 폰이 만든 답 구별 id(미전송 답변 중복 방지) */
  clientId?: string;
  /** PC에 아직 못 올리고 이 폰에 저장한 답(id는 -1) */
  queued?: boolean;
}

export const FEEDBACK_CHOICES = ["어려움", "딱 좋음", "쉬움", "이미 앎", "도움 안 됨"] as const;
export const UNHELPFUL_REASONS = ["주제가 안 맞음", "설명이 별로"] as const;

export type StudyPhase = "loading" | "empty" | "card" | "question" | "check" | "feedback" | "regen";

export interface PhaseInput {
  loaded: boolean;
  cardCount: number;
  questionOpen: boolean;
  submitted: boolean;
  feedbackOpen: boolean;
  /** 서버에 저장된 피드백 값 (없으면 null) */
  feedbackSent: string | null;
}

/** 지금 보여 줄 학습 단계. 딱 좋음 외 피드백을 보냈으면 다음 세트 준비 화면이다. */
export function studyPhase(input: PhaseInput): StudyPhase {
  if (!input.loaded) return "loading";
  if (input.submitted && input.feedbackSent && input.feedbackSent !== "딱 좋음") return "regen";
  if (input.cardCount === 0) return "empty";
  if (input.submitted) return input.feedbackOpen ? "feedback" : "check";
  return input.questionOpen ? "question" : "card";
}

/** 진행 막대에 쓰는 구현된 단계 수와 단계 이름 (예정 단계는 넣지 않는다) */
export const STEP_COUNT = 4;
export const STEP_INFO: Partial<Record<StudyPhase, { step: number; name: string }>> = {
  card: { step: 1, name: "오늘의 카드" },
  question: { step: 2, name: "서술형 적용 문제" },
  check: { step: 3, name: "스스로 확인" },
  feedback: { step: 4, name: "피드백" },
};

/** AI 평가 판정 → 표시용 class */
export function verdictClass(status: string): "met" | "partial" | "miss" {
  return status === "충족" ? "met" : status === "부분" ? "partial" : "miss";
}

/** 기준표 충족 수 요약. 평가가 없으면 null */
export function evaluationSummary(evaluation: Evaluation | null): string | null {
  if (!evaluation || evaluation.criteria.length === 0) return null;
  const met = evaluation.criteria.filter((item) => item.status === "충족").length;
  return `기준 ${evaluation.criteria.length}개 중 ${met}개 충족`;
}

/**
 * 다음 세트 생성이 보류·실패했을 때 넘어갈 카드 위치.
 * 현재 카드는 대기열에 남아 있으므로 그 다음 카드를, 마지막이면 처음 카드를 고른다.
 */
export function nextCardIndex(cards: ReadonlyArray<Pick<Card, "id">>, currentId: string | null): number {
  if (cards.length === 0) return 0;
  const index = currentId ? cards.findIndex((card) => card.id === currentId) : -1;
  if (index < 0) return 0;
  return (index + 1) % cards.length;
}

/** 후속 카드 생성 상태 → 화면 문구 */
export function followUpMessage(status: string | undefined, reason: string | null | undefined): { title: string; detail: string } {
  if (status === "queued") return { title: "피드백을 이 폰에 저장했어요.", detail: "PC에 연결되면 답과 피드백을 올리고, 그때 다음 카드 세트를 다시 만들어요. 그동안 저장된 다음 카드로 이어 갈 수 있어요." };
  if (status === "ready") return { title: "새 카드가 준비됐어요.", detail: "피드백을 반영해 다음 카드 세트를 다시 만들었어요." };
  if (status === "deferred") return { title: "다음 세트 생성을 미뤘어요.", detail: reason ?? "하루 호출 상한에 걸려 다음 배치로 미뤘어요." };
  if (status === "failed") return { title: "다음 세트를 만들지 못했어요.", detail: reason ?? "학습 작업자 호출에 실패했어요." };
  return { title: "문제를 가져오는 중이에요", detail: "PC 학습 작업자가 다음 카드 세트를 다시 만들고 있어요." };
}

/** 막힘 분류 코드 → 명세 4.1의 한국어 이름 */
export const CATEGORY_LABELS: Record<string, string> = {
  concept_gap: "개념 부족",
  tool_usage: "도구 사용법",
  missing_procedure: "절차 누락",
  environment: "환경 문제",
  pending_decision: "결정 대기",
};

export function categoryLabel(category: string | null): string {
  return category ? CATEGORY_LABELS[category] ?? category : "미분류";
}

/** 학습 후보로 가는 분류인가 (명세 4.1 3번) */
export function isLearningCategory(category: string | null): boolean {
  return category === "concept_gap" || category === "tool_usage";
}

export function obsidianLink(sourcePath: string): string {
  return `obsidian://open?file=${encodeURIComponent(sourcePath)}`;
}
