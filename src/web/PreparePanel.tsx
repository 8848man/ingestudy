import { useEffect, useState } from "react";

interface PrepareState { status: string; stage: string | null; processed: number; pending: number; remainingCalls: number; message: string }

export function PreparePanel() {
  const [state, setState] = useState<PrepareState | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const read = () => void fetch("/api/prepare").then((r) => r.json()).then(setState).catch(() => setError("준비 상태를 확인하지 못했습니다."));
    read();
    const timer = setInterval(read, 1500);
    return () => clearInterval(timer);
  }, []);
  async function act(url: string) {
    try {
      const response = await fetch(url, { method: "POST" });
      const body = await response.json() as PrepareState & { error?: string };
      if (!response.ok) throw new Error(body.error ?? "작업을 시작하지 못했습니다.");
      setState(body); setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "작업을 실행하지 못했습니다."); }
  }
  return <section className="card-panel">
    <div className="panel-head"><div><h2>학습 준비</h2><p className="subtle">새 기록 읽기 → 막힘 분류 → 카드 만들기</p></div></div>
    <div className="panel-body">
      <p className="subtle">처리할 미분류 막힘 {state?.pending ?? "—"}건 · 오늘 남은 AI 호출 {state?.remainingCalls ?? "—"}회</p>
      <p role="status">{state?.message || "준비 버튼을 눌러 시작하세요."} {state?.status === "running" && `(${state.stage}, ${state.processed}건 처리)`}</p>
      {error && <p className="status-err" role="alert">{error}</p>}
      <div className="actions">
        <button className="btn primary full" type="button" disabled={state?.status === "running"} onClick={() => void act("/api/prepare")}>새 기록 읽고 카드 만들기</button>
        {state?.status === "running" && <button className="btn" type="button" onClick={() => void act("/api/prepare/stop")}>멈추기</button>}
      </div>
      <details><summary>단계별 실행</summary><p className="subtle">준비 작업은 바뀐 기록만 읽고, 미분류 막힘을 분류한 뒤 카드 대기열을 채웁니다.</p></details>
    </div>
  </section>;
}
