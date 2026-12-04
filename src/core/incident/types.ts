/**
 * 막힘(Incident) — 명세 4.1·5장 A.
 * 분류(category)는 이 단계에서 채우지 않는다. 학습 작업자(AI 어댑터)가 다음 PR에서 제안한다.
 */

export const INCIDENT_CATEGORIES = ["concept_gap", "tool_usage", "missing_procedure", "environment", "pending_decision"] as const;
/** 개념 부족 / 도구 사용법 / 절차 누락 / 환경 문제 / 결정 대기 */
export type IncidentCategory = (typeof INCIDENT_CATEGORIES)[number];

/** `work_note_blocked`: 작업 방식 메모의 "막힌 것" 줄, `resolved_issue`: 해결된 이슈 줄 */
export type IncidentKind = "work_note_blocked" | "resolved_issue";

export interface IncidentLink {
  target: string;
  alias: string | null;
}

export interface IncidentDraft {
  /** 출처 경로 + 원문으로 만든 안정 ID. 같은 원문을 다시 파싱하면 같은 ID */
  id: string;
  kind: IncidentKind;
  projectSlug: string;
  /** 월별 파일의 달 (YYYY-MM) */
  month: string;
  /** 막힘이 생긴 날 (알 수 있을 때만, YYYY-MM-DD) */
  occurredOn: string | null;
  /** `resolved_issue`일 때 ISSUE-NNN */
  issueId: string | null;
  /** 원문 인용 (줄 그대로, 앞의 `- `·`- [x] `만 뺌) */
  quote: string;
  /** 원문에 있는 `[[...]]` 링크 */
  links: IncidentLink[];
}
