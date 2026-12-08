/** 2026-12-07 잠정 결정: 본인 사용 기록이 쌓이면 간격을 재검토한다. */
export const REVIEW_INTERVAL_DAYS = [1, 3, 7, 14] as const;
export const KNOWN_CHECK_FIRST_INTERVAL_INDEX = 1;

export function nextReviewIntervalIndex(current: number, passed: boolean): number {
  return passed ? Math.min(current + 1, REVIEW_INTERVAL_DAYS.length - 1) : 0;
}

export function reviewDueAt(now: string, intervalIndex: number): string {
  const date = new Date(now);
  date.setUTCDate(date.getUTCDate() + REVIEW_INTERVAL_DAYS[intervalIndex]!);
  return date.toISOString();
}
