import { useEffect, useState } from "react";
import { apiFetch } from "./api.js";
import type { AnswerState } from "./studyFlow.js";

interface DueReview {
  cardId: string;
  title: string;
  question: string;
  rubric: string[];
  modelAnswer: string;
  dueAt: string;
}

/** 만기 복습은 PC가 평가한 뒤에만 다음 출제일을 바꾼다. */
export function ReviewTab({ online }: { online: boolean }) {
  const [reviews, setReviews] = useState<DueReview[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [answer, setAnswer] = useState("");
  const [submitted, setSubmitted] = useState<AnswerState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const review = reviews[0];

  async function reload() {
    try {
      const response = await apiFetch("/api/reviews/due");
      if (!response.ok) throw new Error();
      const data = await response.json() as { reviews: DueReview[] };
      setReviews(data.reviews); setError("");
    } catch { setError("복습 문항을 불러오지 못했어요. PC 연결을 확인해 주세요."); }
    finally { setLoaded(true); }
  }

  useEffect(() => { if (online) void reload(); }, [online]);
  useEffect(() => {
    if (!submitted || (submitted.evaluationStatus !== "pending" && !(submitted.evaluationStatus === "done" && submitted.review === "pending"))) return;
    const timer = setInterval(() => {
      apiFetch(`/api/answers/${submitted.id}`).then((r) => r.json()).then((data: { answer: AnswerState }) => setSubmitted(data.answer))
        .catch(() => setError("평가 상태를 불러오지 못했어요."));
    }, 2000);
    return () => clearInterval(timer);
  }, [submitted]);

  async function submit() {
    if (!review || !answer.trim() || busy) return;
    setBusy(true);
    try {
      const response = await apiFetch(`/api/reviews/${encodeURIComponent(review.cardId)}/answer`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answer: answer.trim() }),
      });
      if (!response.ok) throw new Error();
      const data = await response.json() as { id: number };
      setSubmitted({ id: data.id, evaluationStatus: "pending", evaluation: null, feedback: null });
      setError("");
    } catch { setError("답안을 보내지 못했어요. 쓴 답은 그대로 남아 있어요."); }
    finally { setBusy(false); }
  }

  if (!online) return <><p className="eyebrow">복습</p><h2>PC에 연결되면 복습할 수 있어요.</h2><p className="lead">답안을 평가한 뒤 다음 복습 날짜를 정해요.</p></>;
  if (!loaded) return <div className="row"><span className="spinner" aria-hidden="true" />복습 문항을 불러오는 중…</div>;
  return <>
    <p className="eyebrow">복습 · 만기 문항 {reviews.length}개</p>
    {error && <div className="panel alert" role="alert">{error}</div>}
    {!review ? <><h2>지금 복습할 문항이 없어요.</h2><p className="lead">다음 복습 날짜가 오면 여기에 나타나요.</p><button type="button" className="btn full" onClick={() => void reload()}>다시 확인</button></> : <>
      <h2>{review.title}</h2>
      <div className="panel soft"><div className="label">적용 문제</div><p className="copy">{review.question}</p></div>
      {!submitted ? <>
        <div className="field"><label htmlFor="review-answer">내 답</label><textarea id="review-answer" value={answer} onChange={(event) => setAnswer(event.target.value)} rows={7} maxLength={4000} /></div>
        <div className="actions"><button type="button" className="btn primary full" disabled={!answer.trim() || busy} onClick={() => void submit()}>답 내기</button></div>
      </> : <>
        <div className="panel"><div className="label">내 답</div><p className="copy">{answer}</p></div>
        <div className="panel soft"><div className="label">평가 기준표</div><ul className="rubric">{review.rubric.map((item) => <li key={item}>{item}</li>)}</ul></div>
        <div className="panel"><div className="label">모범 답안</div><p className="copy">{review.modelAnswer}</p></div>
        <div className="panel warm" role="status">{submitted.evaluationStatus === "pending" || (submitted.evaluationStatus === "done" && submitted.review === "pending") ? "AI 평가 중이에요. 기준표로 먼저 확인해 보세요."
          : submitted.evaluationStatus === "failed" ? "평가를 마치지 못해 다음 복습 날짜를 바꾸지 않았어요."
          : submitted.review === "passed" ? "기준을 모두 충족했어요. 다음 간격으로 복습을 예약했어요."
          : "기준을 모두 충족하지 못했어요. 하루 뒤 다시 복습해요."}</div>
        {submitted.evaluationStatus !== "pending" && submitted.review !== "pending" || submitted.evaluationStatus === "failed" ? <div className="actions"><button type="button" className="btn primary full" onClick={() => { setSubmitted(null); setAnswer(""); void reload(); }}>다음 복습 문항 보기 →</button></div> : null}
      </>}
    </>}
  </>;
}
