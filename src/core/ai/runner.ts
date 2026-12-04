/**
 * AI 호출 어댑터 자리 (명세 13장).
 *
 * 학습 작업자는 API 키 없이 로컬 실행 도구를 헤드리스로 부르는 어댑터(기본 `claude -p`, 대안 `codex exec`)를
 * 이 인터페이스 뒤에 둔다. 2차 사용자 단계에서는 API 어댑터를 같은 인터페이스로 붙인다.
 * 이 PR에는 실제 호출 구현이 없다. 막힘 분류·카드 세트 생성·평가는 다음 PR에서 구현한다.
 */

export type AiJobKind = "classify" | "generate_set" | "evaluate";
export type AiJobTrigger = "batch" | "feedback" | "incident";

export interface AiRunRequest {
  kind: AiJobKind;
  trigger: AiJobTrigger;
  /** 실행 도구에 넘길 프롬프트. 볼트 원문은 필요한 부분만, 민감 정보를 가린 뒤 넣는다. */
  prompt: string;
  timeoutMs?: number;
}

export interface AiRunResult {
  ok: boolean;
  /** 실행 도구 이름 (예: claude-cli, codex-cli, api) */
  tool: string;
  durationMs: number;
  output?: string;
  /** 실패 사유. 한도 초과는 `limit`로 표시해 다음 배치로 미룬다 */
  error?: { code: "not_configured" | "limit" | "timeout" | "failed"; message: string };
}

export interface AiRunner {
  readonly name: string;
  run(req: AiRunRequest): Promise<AiRunResult>;
}

/** 아직 어댑터를 고르지 않은 상태. 항상 not_configured로 실패한다. */
export class NotConfiguredRunner implements AiRunner {
  readonly name = "not-configured";
  async run(_req: AiRunRequest): Promise<AiRunResult> {
    return { ok: false, tool: this.name, durationMs: 0, error: { code: "not_configured", message: "AI 어댑터가 설정되지 않았습니다." } };
  }
}
