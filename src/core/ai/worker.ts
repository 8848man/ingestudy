import type { Store } from "../db/store.js";
import { INCIDENT_CATEGORIES, type IncidentCategory } from "../incident/types.js";
import type { AiRunner, AiRunRequest, AiRunResult } from "./runner.js";
import { INCIDENT_BATCH_SIZE, INCIDENT_QUOTE_LENGTH, parseBatch } from "./batch.js";

/** 볼트 문장을 외부 실행 도구에 보내기 전 알려진 비밀·식별자 패턴을 제거한다. */
export function redactForAi(text: string): string {
  return text
    .replace(/(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16})/g, "[REDACTED:token]")
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, "[REDACTED:email]")
    .replace(/\b01[016789]-?\d{3,4}-?\d{4}\b/g, "[REDACTED:phone]")
    .replace(/\b((?:api[_-]?key|token|password|secret)\s*[:=]\s*)[^\s"\\,}]+/gi, "$1[REDACTED:secret]");
}

function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function parseCategory(value: unknown): { category: IncidentCategory; confidence: number } {
  if (typeof value !== "object" || value === null) throw new Error("분류 결과가 객체가 아닙니다.");
  const { category, confidence } = value as Record<string, unknown>;
  if (!INCIDENT_CATEGORIES.includes(category as IncidentCategory) || typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw new Error("분류 결과의 category 또는 confidence가 올바르지 않습니다.");
  }
  return { category: category as IncidentCategory, confidence };
}

export class LearningWorker {
  constructor(private readonly store: Store, private readonly runner: AiRunner, private readonly dailyLimit: number, private readonly clock: () => Date = () => new Date()) {
    if (!Number.isInteger(dailyLimit) || dailyLimit < 1) throw new Error("하루 호출 상한은 1 이상의 정수여야 합니다.");
  }

  private async invoke(req: AiRunRequest, validate?: (output: string) => void): Promise<AiRunResult> {
    const now = this.clock();
    const id = this.store.reserveJob(req.kind, req.trigger, this.runner.name, localDay(now), this.dailyLimit, now.toISOString());
    if (id === null) return { ok: false, tool: this.runner.name, durationMs: 0, error: { code: "limit", message: "하루 호출 상한에 도달했습니다. 다음 배치에서 다시 처리합니다." } };
    let result: AiRunResult;
    try {
      result = await this.runner.run(req);
      if (result.ok && validate) validate(result.output ?? "");
    } catch (error) {
      result = { ok: false, tool: this.runner.name, durationMs: 0, error: { code: "failed", message: error instanceof Error ? error.message : "결과를 처리할 수 없습니다." } };
    }
    this.store.finishJob(id, result, this.clock().toISOString());
    return result;
  }

  /** 세트 생성·평가도 동일한 상한과 기록을 거친다. 호출 입력은 호출자가 최소화한다. */
  run(req: AiRunRequest, validate?: (output: string) => void): Promise<AiRunResult> {
    return this.invoke({ ...req, prompt: redactForAi(req.prompt) }, validate);
  }

  /** 미분류 사건만 처리한다. 실패 시 분류하지 않고 다음 실행에 남긴다. */
  async classifyPending(shouldStop: () => boolean = () => false, onProgress: () => void = () => {}): Promise<{ classified: number; deferred: number; failed: number }> {
    const pending = this.store.unclassifiedIncidents();
    let classified = 0;
    let deferred = 0;
    let failed = 0;
    for (let index = 0; index < pending.length; index += INCIDENT_BATCH_SIZE) {
      if (shouldStop()) break;
      const batch = pending.slice(index, index + INCIDENT_BATCH_SIZE);
      let parsed: Map<string, ReturnType<typeof parseCategory>> | undefined;
      const prompt = `각 막힘을 정확히 한 분류로 제안하세요. 추론은 사용자 사실로 단정하지 마세요. 입력 id를 그대로 사용해 JSON 배열만 출력하세요: [{"id":"입력 id","category":"concept_gap|tool_usage|missing_procedure|environment|pending_decision","confidence":0.0}]. 모든 입력에 한 항목씩 답하세요.\n분류 뜻: concept_gap=개념 부족, tool_usage=도구 사용법, missing_procedure=절차 누락, environment=환경 문제, pending_decision=결정 대기.\n막힘: ${JSON.stringify(batch.map((incident) => ({ id: incident.id, quote: incident.quote.slice(0, INCIDENT_QUOTE_LENGTH) })))}`;
      const result = await this.run({ kind: "classify", trigger: "batch", prompt }, (output) => {
        const allowed = new Set(batch.map((incident) => incident.id));
        const categories = new Map<string, ReturnType<typeof parseCategory>>();
        for (const item of parseBatch(output)) {
          if (typeof item !== "object" || item === null || Array.isArray(item)) throw new Error("분류 항목이 객체가 아닙니다.");
          const id = (item as Record<string, unknown>).id;
          if (typeof id !== "string" || !allowed.has(id) || categories.has(id)) throw new Error("분류 id가 누락·중복되거나 입력에 없습니다.");
          categories.set(id, parseCategory(item));
        }
        if (categories.size !== batch.length) throw new Error("일부 막힘의 분류가 누락됐습니다.");
        parsed = categories;
      });
      if (result.error?.code === "limit") {
        deferred = pending.length - index;
        break;
      }
      if (!result.ok || !parsed) {
        failed += batch.length;
        for (const _ of batch) onProgress();
        continue;
      }
      for (const incident of batch) {
        const category = parsed.get(incident.id)!;
        this.store.setIncidentCategory(incident.id, category.category, category.confidence, this.clock().toISOString());
        classified++;
        onProgress();
      }
    }
    return { classified, deferred, failed };
  }
}
