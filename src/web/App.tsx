import { useEffect, useState } from "react";

interface Incident {
  id: string;
  kind: "work_note_blocked" | "resolved_issue";
  projectSlug: string;
  occurredOn: string | null;
  issueId: string | null;
  quote: string;
  category: string | null;
}

const categoryLabel: Record<string, string> = {
  concept_gap: "개념 부족", tool_usage: "도구 사용법", missing_procedure: "절차 누락",
  environment: "환경 문제", pending_decision: "결정 대기",
};

/** 0단계 골격 화면: 뽑힌 막힘 목록만 보여 준다. 카드·문제·평가 화면은 다음 PR. */
export function App() {
  const [incidents, setIncidents] = useState<Incident[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/incidents")
      .then((r) => r.json())
      .then((d: { incidents: Incident[] }) => setIncidents(d.incidents))
      .catch((e: unknown) => setError(String(e)));
  }, []);

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", maxWidth: 880, margin: "2rem auto", padding: "0 1rem" }}>
      <h1>Ingestudy · 막힘 목록</h1>
      <p>볼트 기록에서 뽑은 막힘입니다. <code>npm run classify</code>로 분류를 제안할 수 있습니다. 학습 카드는 아직 만들지 않습니다.</p>
      {error && <p role="alert">불러오기 실패: {error}</p>}
      {incidents === null ? (
        <p>불러오는 중…</p>
      ) : incidents.length === 0 ? (
        <p>아직 없습니다. <code>npm run scan</code>으로 볼트를 읽으세요.</p>
      ) : (
        <ul>
          {incidents.map((i) => (
            <li key={i.id} style={{ marginBottom: "0.75rem" }}>
              <strong>{i.projectSlug}</strong> · {i.kind === "resolved_issue" ? i.issueId : "막힌 것"} · {i.occurredOn ?? "날짜 모름"} · {i.category ? categoryLabel[i.category] ?? i.category : "미분류"}
              <div style={{ whiteSpace: "pre-wrap" }}>{i.quote}</div>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
