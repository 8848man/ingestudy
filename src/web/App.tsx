import { useEffect, useState } from "react";

import { SettingsPage } from "./SettingsPage.js";

interface Card {
  id: string;
  title: string;
  reason: string;
  explanation: string;
  example: string;
  question: string;
  rubric: string[];
  modelAnswer: string;
  sourcePath: string;
}
interface Evaluation { criteria: Array<{ criterion: string; status: string; evidence: string }> }
interface AnswerState { id: number; evaluationStatus: string; evaluation: Evaluation | null; feedback: string | null;
  followUp?: { status: string; card_id: string | null; reason: string | null } | null;
  appeal?: { reason: string; status: string; evaluation: Evaluation | null } | null }
const feedbackChoices = ["어려움", "딱 좋음", "쉬움", "이미 앎", "도움 안 됨"];

export function App() {
  if (window.location.pathname === "/ingest") return <SettingsPage />;
  return <StudyPage />;
}

function StudyPage() {
  const [cards, setCards] = useState<Card[]>([]);
  const [selected, setSelected] = useState(0);
  const [answer, setAnswer] = useState("");
  const [submitted, setSubmitted] = useState<AnswerState | null>(null);
  const [note, setNote] = useState("");
  const [feedbackReason, setFeedbackReason] = useState("");
  const [appealReason, setAppealReason] = useState("");
  const [error, setError] = useState("");
  const card = cards[selected];

  useEffect(() => {
    fetch("/api/cards").then((r) => r.json()).then((data: { cards: Card[] }) => setCards(data.cards))
      .catch(() => setError("카드를 불러오지 못했습니다."));
  }, []);
  useEffect(() => {
    if (!submitted || (submitted.evaluationStatus !== "pending" && submitted.followUp?.status !== "pending" && submitted.appeal?.status !== "pending")) return;
    const timer = setInterval(() => {
      fetch(`/api/answers/${submitted.id}`).then((r) => r.json()).then((data: { answer: AnswerState }) => {
        setSubmitted(data.answer);
        if (data.answer.followUp?.status === "ready") void refreshCards(data.answer.followUp.card_id);
      })
        .catch(() => setError("평가 상태를 불러오지 못했습니다."));
    }, 2000);
    return () => clearInterval(timer);
  }, [submitted]);

  async function refreshCards(nextId: string | null) {
    const data = await (await fetch("/api/cards")).json() as { cards: Card[] };
    setCards(data.cards);
    const index = nextId ? data.cards.findIndex((item) => item.id === nextId) : 0;
    setSelected(Math.max(0, index)); setAnswer(""); setSubmitted(null); setNote(""); setFeedbackReason(""); setAppealReason("");
  }

  async function submitAnswer() {
    if (!card || !answer.trim()) return;
    const res = await fetch("/api/answers", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cardId: card.id, answer }) });
    if (!res.ok) { setError("답안 저장에 실패했습니다."); return; }
    const data = await res.json() as { id: number };
    setSubmitted({ id: data.id, evaluationStatus: "pending", evaluation: null, feedback: null });
    setError("");
  }
  async function sendFeedback(value: string) {
    if (!submitted) return;
    const res = await fetch(`/api/answers/${submitted.id}/feedback`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ feedback: value, note, ...(value === "도움 안 됨" ? { reason: feedbackReason } : {}) }) });
    if (res.ok) {
      const data = await (await fetch(`/api/answers/${submitted.id}`)).json() as { answer: AnswerState };
      setSubmitted(data.answer);
      if (value === "딱 좋음") await refreshCards(null);
    }
    else setError("피드백 저장에 실패했습니다.");
  }
  async function sendAppeal() {
    if (!submitted || !appealReason.trim()) return;
    const res = await fetch(`/api/answers/${submitted.id}/appeal`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: appealReason }) });
    if (!res.ok) { setError("이의 제기 저장에 실패했습니다."); return; }
    setSubmitted({ ...submitted, appeal: { reason: appealReason.trim(), status: "pending", evaluation: null } });
  }
  return <main style={{ fontFamily: "system-ui, sans-serif", maxWidth: 850, margin: "2rem auto", padding: "0 1rem", lineHeight: 1.6 }}>
    <nav><a href="/ingest">자료 연결 · 설정</a></nav>
    <h1>Ingestudy · 학습 카드</h1>
    <p>PC에서 기록의 막힘을 학습합니다. 새 카드는 <code>npm run generate</code>로 만듭니다.</p>
    {error && <p role="alert">{error}</p>}
    {!card ? <p>학습 카드가 없습니다. 볼트 스캔과 분류 뒤 카드를 생성하세요.</p> : <>
      <nav aria-label="카드 선택"><select value={selected} onChange={(e) => { setSelected(Number(e.target.value)); setAnswer(""); setSubmitted(null); setNote(""); setFeedbackReason(""); setAppealReason(""); }}>
        {cards.map((c, i) => <option key={c.id} value={i}>{i + 1}. {c.title}</option>)}
      </select> <span>{selected + 1} / {cards.length}</span></nav>
      <article>
        <h2>{card.title}</h2>
        <p><strong>배우는 이유</strong> {card.reason}</p>
        <p><strong>핵심 설명</strong><br />{card.explanation}</p>
        <p><strong>예시</strong><br />{card.example}</p>
        <p><small>출처: <a href={`obsidian://open?file=${encodeURIComponent(card.sourcePath)}`}>{card.sourcePath}</a></small></p>
        <h3>서술형 적용 문제</h3><p>{card.question}</p>
        <textarea aria-label="답안" value={answer} onChange={(e) => setAnswer(e.target.value)} disabled={submitted !== null} rows={6} maxLength={4000} style={{ width: "100%" }} />
        {!submitted && <button onClick={() => void submitAnswer()} disabled={!answer.trim()}>답안 제출</button>}
        {submitted && <section aria-live="polite">
          <h3>자기 확인</h3><ol>{card.rubric.map((item) => <li key={item}>{item}</li>)}</ol>
          <p><strong>모범 답안</strong><br />{card.modelAnswer}</p>
          <h3>AI 평가</h3>
          {submitted.evaluationStatus === "pending" ? <p>평가 중…</p> : submitted.evaluationStatus === "failed" ? <p>평가에 실패했습니다. 기준표와 모범 답안으로 확인하세요.</p> :
            <ul>{submitted.evaluation?.criteria.map((item) => <li key={item.criterion}>{item.criterion}: <strong>{item.status}</strong> — {item.evidence}</li>)}</ul>}
          {submitted.evaluationStatus === "done" && <section>
            <h4>평가 이의 제기</h4>
            {!submitted.appeal ? <><textarea aria-label="이의 이유" value={appealReason} maxLength={1000} onChange={(e) => setAppealReason(e.target.value)} /><button onClick={() => void sendAppeal()} disabled={!appealReason.trim()}>이의 제기</button></> : <>
              <p>이의 이유: {submitted.appeal.reason}</p>
              <p>{submitted.appeal.status === "pending" ? "재평가 중…" : submitted.appeal.status === "deferred" ? "호출 한도로 재평가가 보류되었습니다." : submitted.appeal.status === "failed" ? "재평가에 실패했습니다." : "재평가 결과"}</p>
              {submitted.appeal.evaluation && <ul>{submitted.appeal.evaluation.criteria.map((item) => <li key={item.criterion}>{item.criterion}: <strong>{item.status}</strong> — {item.evidence}</li>)}</ul>}
            </>}
          </section>}
          <h3>피드백</h3><input aria-label="선택 메모" placeholder="선택 메모" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
          {!submitted.feedback && <fieldset><legend>도움 안 됨 이유</legend>{["주제가 안 맞음", "설명이 별로"].map((value) => <label key={value}><input type="radio" name="feedbackReason" checked={feedbackReason === value} onChange={() => setFeedbackReason(value)} />{value}</label>)}</fieldset>}
          <div>{feedbackChoices.map((value) => <button key={value} onClick={() => void sendFeedback(value)} disabled={submitted.feedback !== null || (value === "도움 안 됨" && !feedbackReason)}>{value}</button>)}</div>
          {submitted.feedback && <p>피드백 저장: {submitted.feedback}</p>}
          {submitted.followUp?.status === "pending" && <p>문제를 가져오는 중이에요. 예전에 배운 것들을 복습해볼까요?</p>}
          {submitted.followUp?.status === "ready" && <p>새 카드가 준비되었습니다.</p>}
          {submitted.followUp?.status === "deferred" && <p>호출 한도로 다음 카드 생성이 보류되었습니다.</p>}
          {submitted.followUp?.status === "failed" && <p>다음 카드 생성에 실패했습니다.</p>}
        </section>}
      </article>
    </>}
  </main>;
}
