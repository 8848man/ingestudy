/** 한 호출에서 처리할 최대 사건 수와 사건별 AI 인용 길이. */
export const INCIDENT_BATCH_SIZE = 50;
export const INCIDENT_QUOTE_LENGTH = 1000;

export function parseBatch(output: string): unknown[] {
  const value: unknown = JSON.parse(output.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  if (!Array.isArray(value)) throw new Error("배치 결과가 JSON 배열이 아닙니다.");
  return value;
}
