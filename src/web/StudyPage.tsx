import { useEffect, useState } from "react";

import {
  type AnswerState, type Card, type Evaluation, type StudyPhase,
  FEEDBACK_CHOICES, STEP_COUNT, STEP_INFO, UNHELPFUL_REASONS,
  evaluationSummary, followUpMessage, nextCardIndex, obsidianLink, studyPhase, verdictClass,
} from "./studyFlow.js";
import { useHealth } from "./useHealth.js";
import { type PairStatus, UNAUTHORIZED_EVENT, apiFetch, fetchPairStatus } from "./api.js";
import { PairScreen } from "./PairScreen.js";
import { ReviewTab } from "./ReviewTab.js";
import {
  type FlushResult, OFFLINE_CARD_LIMIT, OFFLINE_EVENT, clearOfflineCards, connectionLabel, flushOutbox, loadOutbox, newClientId,
  offlineQueue, queueAnswer, queueFeedback, queueTask, saveOfflineCards,
} from "./offline.js";

/** 미전송 답변을 올린 뒤 화면에 알리는 이벤트(detail: FlushResult) */
const FLUSH_EVENT = "ingestudy:flushed";

function notifyOffline(): void { window.dispatchEvent(new Event(OFFLINE_EVENT)); }

function offlineCounts(): { cached: number; unsent: number } {
  try { return { cached: offlineQueue(localStorage).length, unsent: loadOutbox(localStorage).length }; }
  catch { return { cached: 0, unsent: 0 }; }
}

let flushing = false;
/** 미전송 답변·피드백을 올린다. 동시에 두 번 돌지 않게 막는다. */
async function flushNow(): Promise<void> {
  if (flushing || loadOutbox(localStorage).length === 0) return;
  flushing = true;
  try {
    const result = await flushOutbox(localStorage, (path, body) => apiFetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    window.dispatchEvent(new CustomEvent<FlushResult>(FLUSH_EVENT, { detail: result }));
  } finally { flushing = false; notifyOffline(); }
}

type Tab = "today" | "review" | "settings";

/** 폰 학습 화면 `/study` — 흐름은 docs/ux-flow.md 1장 */
export function StudyPage() {
  const [tab, setTab] = useState<Tab>("today");
  const [pair, setPair] = useState<PairStatus>("checking");
  const { connection } = useHealth();
  const [counts, setCounts] = useState(offlineCounts);
  useEffect(() => {
    const check = () => { void fetchPairStatus().then(setPair); };
    check();
    // 쓰는 중에 PC에서 해제되면 연결 화면으로 돌아간다.
    window.addEventListener(UNAUTHORIZED_EVENT, check);
    const update = () => setCounts(offlineCounts());
    window.addEventListener(OFFLINE_EVENT, update);
    return () => { window.removeEventListener(UNAUTHORIZED_EVENT, check); window.removeEventListener(OFFLINE_EVENT, update); };
  }, []);
  // 해제된 폰에는 카드를 남기지 않는다. 미전송 답변은 다시 연결하면 올릴 수 있게 둔다.
  useEffect(() => { if (pair === "revoked") { clearOfflineCards(localStorage); notifyOffline(); } }, [pair]);
  // 오프라인으로 열었다가 PC가 다시 닿으면 연결 상태를 다시 확인한다.
  useEffect(() => { if (connection === "online" && pair === "offline") void fetchPairStatus().then(setPair); }, [connection, pair]);
  const paired = pair === "local" || pair === "approved";
  // 연결되면 미전송 답변을 올리고, 남아 있으면 15초마다 다시 시도한다.
  useEffect(() => {
    if (!paired || connection !== "online" || counts.unsent === 0) return;
    void flushNow();
    const timer = setInterval(() => void flushNow(), 15_000);
    return () => clearInterval(timer);
  }, [paired, connection, counts.unsent]);
  // PC에 닿지 않아도 저장된 카드나 미전송 답변이 있으면 학습 화면을 그대로 쓴다.
  const offlineStudy = pair === "offline" && (counts.cached > 0 || counts.unsent > 0);
  const online = connection === "online" && pair !== "offline";
  const statusLabel = pair === "checking" ? "연결 확인 중" : !paired && pair !== "offline" ? "PC 연결 전"
    : online || connection === "offline" || pair === "offline" ? connectionLabel(online, counts.cached, counts.unsent) : "연결 확인 중";
  const dotClass = online ? (counts.unsent > 0 ? "wait" : "") : pair === "offline" || connection === "offline" ? "off" : "wait";
  return <div className="study-layout">
    <div className="device">
      <header className="topbar">
        <a className="app-title" href="/study">↗ Ingestudy</a>
        <div className="pc-status" role="status"><span className={`dot ${dotClass}`} />{statusLabel}</div>
      </header>
      <main className="study-main">
        {pair === "checking" ? <div className="row" style={{ justifyContent: "flex-start" }}><span className="spinner" aria-hidden="true" /><span className="subtle">PC 연결 확인 중…</span></div>
          : pair === "offline" && !offlineStudy ? <Offline onRetry={() => { setPair("checking"); void fetchPairStatus().then(setPair); }} />
          : !paired && !offlineStudy ? <PairScreen status={pair} onStatus={setPair} />
          : <>
            <div hidden={tab !== "today"}><TodayTab online={online} onReview={() => setTab("review")} /></div>
            {tab === "review" && <ReviewTab online={online} />}
            {tab === "settings" && <SettingsTab />}
          </>}
      </main>
      {(paired || offlineStudy) && <nav className="tabbar" aria-label="하단 메뉴">
        <button type="button" className={tab === "today" ? "active" : ""} aria-current={tab === "today" ? "page" : undefined} onClick={() => setTab("today")}><span className="icon">⌂</span>오늘</button>
        <button type="button" className={tab === "review" ? "active" : ""} aria-current={tab === "review" ? "page" : undefined} onClick={() => setTab("review")}><span className="icon">↻</span>복습</button>
        <button type="button" disabled title="1단계 예정"><span className="icon">◷</span>기록<small>준비 중</small></button>
        <button type="button" className={tab === "settings" ? "active" : ""} aria-current={tab === "settings" ? "page" : undefined} onClick={() => setTab("settings")}><span className="icon">⚙</span>설정</button>
      </nav>}
    </div>
  </div>;
}

function Offline({ onRetry }: { onRetry: () => void }) {
  return <>
    <p className="eyebrow">PC 연결</p>
    <h2>PC에 연결되지 않아요.</h2>
    <p className="lead">PC에서 Ingestudy가 켜져 있는지, 폰이 PC와 같은 와이파이에 있는지 확인해 주세요.</p>
    <p className="subtle">이 폰에 저장된 카드가 없어요. PC에 한 번 연결해 카드를 받으면 다음 카드 {OFFLINE_CARD_LIMIT}장까지 저장돼 연결이 끊겨도 학습할 수 있어요.</p>
    <div className="actions"><button type="button" className="btn primary full" onClick={onRetry}>다시 연결</button></div>
  </>;
}

function Steps({ phase }: { phase: StudyPhase }) {
  const info = STEP_INFO[phase];
  if (!info) return null;
  return <>
    <p className="eyebrow">오늘 · {info.step}/{STEP_COUNT} {info.name}</p>
    <div className="steps" role="progressbar" aria-label="오늘 카드 진행" aria-valuemin={1} aria-valuemax={STEP_COUNT} aria-valuenow={info.step}>
      {Array.from({ length: STEP_COUNT }, (_, i) => <span key={i} className={i < info.step ? "on" : ""} />)}
    </div>
  </>;
}

function TodayTab({ online, onReview }: { online: boolean; onReview: () => void }) {
  const [pendingTasks, setPendingTasks] = useState<Array<{ id: number; title: string; text: string }>>([]);
  const [taskResult, setTaskResult] = useState("");
  const [cards, setCards] = useState<Card[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState(0);
  const [questionOpen, setQuestionOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const [answer, setAnswer] = useState("");
  const [submitted, setSubmitted] = useState<AnswerState | null>(null);
  const [note, setNote] = useState("");
  const [pendingFeedback, setPendingFeedback] = useState<string | null>(null);
  const [feedbackReason, setFeedbackReason] = useState("");
  const [appealOpen, setAppealOpen] = useState(false);
  const [appealReason, setAppealReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** PC에 닿지 않아 이 폰에 저장된 카드로 학습하는 중 */
  const [offline, setOffline] = useState(false);
  const [dueReviews, setDueReviews] = useState(0);
  const [taskChoice, setTaskChoice] = useState<"unset" | "selected" | "skipped">("unset");
  const [taskQueued, setTaskQueued] = useState(false);
  const card = cards[selected];
  const phase = studyPhase({ loaded, cardCount: cards.length, questionOpen, submitted: submitted !== null, feedbackOpen, feedbackSent: submitted?.feedback ?? null });

  useEffect(() => {
    if (phase !== "regen" || offline) return;
    let active = true;
    const load = () => { void apiFetch("/api/reviews/due").then((response) => response.json())
      .then((body: { reviews: unknown[] }) => { if (active) setDueReviews(body.reviews.length); }).catch(() => {}); };
    load();
    const timer = setInterval(load, 15_000);
    return () => { active = false; clearInterval(timer); };
  }, [phase, offline]);

  function loadPendingTasks() {
    void apiFetch("/api/tasks/pending").then((response) => {
      if (!response.ok) throw new Error();
      return response.json();
    }).then((body: { tasks: Array<{ id: number; title: string; text: string }> }) => setPendingTasks(body.tasks)).catch(() => {});
  }

  useEffect(() => {
    void loadCards().then((result) => {
      setCards(result.cards); setOffline(result.offline); setLoaded(true);
      if (result.offline && result.cards.length === 0) setError("카드를 불러오지 못했습니다. PC 서버가 켜져 있는지 확인하세요.");
    });
  }, []);
  useEffect(() => { if (online) loadPendingTasks(); }, [online]);
  // 미전송 답을 올렸으면 서버 답변 id로 바꿔 AI 평가를 이어 받는다.
  useEffect(() => {
    const onFlushed = (event: Event) => {
      const { uploaded, stopped } = (event as CustomEvent<FlushResult>).detail;
      if (!stopped) { setOffline(false); loadPendingTasks(); }
      setTaskQueued((current) => current && Boolean(loadOutbox(localStorage).find((item) => item.clientId === submitted?.clientId)?.taskChosen));
      setSubmitted((current) => {
        const id = current?.clientId ? uploaded[current.clientId] : undefined;
        if (!current || id === undefined) return current;
        const followUp = current.followUp?.status === "queued" ? null : current.followUp;
        return { ...current, id, evaluationStatus: "pending", followUp, queued: false };
      });
    };
    window.addEventListener(FLUSH_EVENT, onFlushed);
    return () => window.removeEventListener(FLUSH_EVENT, onFlushed);
  }, [submitted?.clientId]);
  useEffect(() => {
    if (!submitted || submitted.queued || (submitted.evaluationStatus !== "pending" && submitted.followUp?.status !== "pending" && submitted.appeal?.status !== "pending")) return;
    const timer = setInterval(() => {
      apiFetch(`/api/answers/${submitted.id}`).then((r) => r.json()).then((data: { answer: AnswerState }) => setSubmitted({ ...data.answer, clientId: submitted.clientId }))
        .catch(() => setError("평가 상태를 불러오지 못했습니다."));
    }, 2000);
    return () => clearInterval(timer);
  }, [submitted]);

  function resetCardState() {
    setQuestionOpen(false); setFeedbackOpen(false); setShowQueue(false); setAnswer(""); setSubmitted(null); setNote("");
    setPendingFeedback(null); setFeedbackReason(""); setAppealOpen(false); setAppealReason(""); setError("");
    setTaskChoice("unset"); setTaskQueued(false);
  }

  async function chooseTask() {
    if (!submitted || !card || busy) return;
    const queue = () => {
      queueTask(localStorage, { clientId: submitted.clientId ?? newClientId(), cardId: card.id, answerId: submitted.queued ? undefined : submitted.id });
      notifyOffline(); setTaskChoice("selected"); setTaskQueued(true); setError("");
    };
    if (submitted.queued || offline) { queue(); return; }
    setBusy(true);
    try {
      const response = await apiFetch(`/api/answers/${submitted.id}/task`, { method: "POST" });
      if (response.status === 409) { setTaskChoice("selected"); setError(""); return; }
      if (!response.ok) {
        if (response.status === 400) { setError("실행 task를 저장하지 못했어요. 다시 선택해 주세요."); return; }
        queue(); return;
      }
      setTaskChoice("selected"); setError("");
    } catch { queue(); }
    finally { setBusy(false); }
  }

  async function followUpTask(status: "done" | "not_done" | "skipped") {
    const task = pendingTasks[0];
    if (!task || busy) return;
    setBusy(true);
    try {
      const response = await apiFetch(`/api/tasks/${task.id}/follow-up`, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ status, result: taskResult }) });
      if (!response.ok) throw new Error();
      setPendingTasks((current) => current.slice(1)); setTaskResult(""); setError("");
    } catch { setError("task 결과를 저장하지 못했어요. 다시 시도해 주세요."); }
    finally { setBusy(false); }
  }
  function selectCard(index: number) { setSelected(index); resetCardState(); window.scrollTo(0, 0); }

  async function refreshCards(pick: (list: Card[]) => number) {
    const result = await loadCards();
    setCards(result.cards); setOffline(result.offline);
    setSelected(Math.max(0, Math.min(pick(result.cards), result.cards.length - 1)));
    resetCardState();
    window.scrollTo(0, 0);
  }

  async function submitAnswer() {
    if (!card || !answer.trim() || busy) return;
    setBusy(true);
    const clientId = newClientId();
    const queue = () => {
      // PC에 닿지 않으면 이 폰에 저장하고, 기준표·모범 답안 자기 확인은 그대로 이어 간다.
      queueAnswer(localStorage, { clientId, cardId: card.id, answer: answer.trim(), createdAt: new Date().toISOString() });
      notifyOffline();
      setSubmitted({ id: -1, clientId, queued: true, evaluationStatus: "pending", evaluation: null, feedback: null });
      setError("");
      window.scrollTo(0, 0);
    };
    try {
      if (offline) { queue(); return; }
      const res = await apiFetch("/api/answers", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cardId: card.id, answer, clientId }) });
      if (!res.ok) { setError("답안 저장에 실패했습니다. 쓴 답은 그대로 남아 있어요."); return; }
      const data = await res.json() as { id: number };
      setSubmitted({ id: data.id, clientId, evaluationStatus: "pending", evaluation: null, feedback: null });
      setError("");
      window.scrollTo(0, 0);
    } catch { queue(); }
    finally { setBusy(false); }
  }
  async function sendFeedback() {
    if (!card || !submitted || !pendingFeedback || busy) return;
    if (pendingFeedback === "도움 안 됨" && !feedbackReason) return;
    setBusy(true);
    const feedback = { feedback: pendingFeedback, note, ...(pendingFeedback === "도움 안 됨" ? { reason: feedbackReason } : {}) };
    const queue = async () => {
      // 답과 함께 피드백도 저장해 두고, 연결되면 차례로 올린다.
      queueFeedback(localStorage, { clientId: submitted.clientId ?? newClientId(), cardId: card.id, answerId: submitted.queued ? undefined : submitted.id }, feedback);
      notifyOffline();
      setOffline(true);
      if (pendingFeedback === "딱 좋음") { await refreshCards(() => 0); return; }
      setSubmitted({ ...submitted, queued: true, feedback: pendingFeedback, followUp: { status: "queued", card_id: null, reason: null } });
      setError("");
      window.scrollTo(0, 0);
    };
    try {
      if (submitted.queued || offline) { await queue(); return; }
      const res = await apiFetch(`/api/answers/${submitted.id}/feedback`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(feedback) });
      if (!res.ok) { setError("피드백 저장에 실패했습니다."); return; }
      if (pendingFeedback === "딱 좋음") { await refreshCards(() => 0); return; }
      const data = await (await apiFetch(`/api/answers/${submitted.id}`)).json() as { answer: AnswerState };
      setSubmitted({ ...data.answer, clientId: submitted.clientId });
      window.scrollTo(0, 0);
    } catch { await queue(); }
    finally { setBusy(false); }
  }
  async function sendAppeal() {
    if (!submitted || !appealReason.trim() || busy) return;
    setBusy(true);
    try {
      const res = await apiFetch(`/api/answers/${submitted.id}/appeal`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: appealReason }) });
      if (!res.ok) { setError("이의 제기 저장에 실패했습니다."); return; }
      setSubmitted({ ...submitted, appeal: { reason: appealReason.trim(), status: "pending", evaluation: null } });
    } catch { setError("PC 서버에 연결하지 못했습니다."); }
    finally { setBusy(false); }
  }
  async function retry(kind: "follow-up" | "appeal") {
    if (!submitted || busy) return;
    setBusy(true);
    try {
      const res = await apiFetch(`/api/answers/${submitted.id}/${kind}/retry`, { method: "POST" });
      if (!res.ok) { setError("재시도를 시작하지 못했습니다. PC 연결과 학습 작업자 설정을 확인하세요."); return; }
      const data = await (await apiFetch(`/api/answers/${submitted.id}`)).json() as { answer: AnswerState };
      setSubmitted({ ...data.answer, clientId: submitted.clientId });
      setError("");
    } catch { setError("PC 서버에 연결하지 못했습니다."); }
    finally { setBusy(false); }
  }

  const offlineBox = offline ? <div className="panel soft" role="status" style={{ marginBottom: 14 }}>
    <div className="label">오프라인 학습</div>
    <p className="subtle" style={{ margin: 0 }}>PC에 닿지 않아 이 폰에 저장된 카드로 학습해요. 쓴 답과 피드백은 이 폰에 저장했다가 PC에 연결되면 올려요.</p>
  </div> : null;
  const errorBox = error ? <div className="panel alert" role="alert" style={{ marginBottom: 14 }}>{error}</div> : null;

  if (pendingTasks.length > 0 && !offline && (phase === "card" || phase === "empty")) return <>
    {errorBox}
    <p className="eyebrow">오늘 · 지난 실행 task 회수</p>
    <h2>{pendingTasks[0]!.title}</h2>
    <div className="panel soft"><div className="label">다음 작업 세션에서 해 보기로 한 일</div><p className="copy">{pendingTasks[0]!.text}</p></div>
    <div className="field"><label htmlFor="task-result">결과 붙여넣기 (선택)</label>
      <textarea id="task-result" value={taskResult} maxLength={4000} rows={4} onChange={(event) => setTaskResult(event.target.value)} /></div>
    <div className="actions"><button type="button" className="btn primary" disabled={busy} onClick={() => void followUpTask("done")}>했음</button>
      <button type="button" className="btn" disabled={busy} onClick={() => void followUpTask("not_done")}>못 함</button>
      <button type="button" className="btn" disabled={busy} onClick={() => void followUpTask("skipped")}>건너뜀</button></div>
  </>;

  if (phase === "loading") return <div className="row" style={{ justifyContent: "flex-start" }}><span className="spinner" aria-hidden="true" /><span className="subtle">카드를 불러오는 중…</span></div>;

  if (phase === "empty" && offline) return <>
    {errorBox}
    <p className="eyebrow">오늘 · 오프라인</p>
    <h2>저장된 카드를 모두 학습했어요.</h2>
    <p className="lead">PC에 연결되면 쓴 답과 피드백을 올리고 다음 카드를 받아 와요.</p>
    <div className="actions"><button type="button" className="btn primary full" disabled={busy} onClick={() => void refreshCards(() => 0)}>다시 연결해 카드 받기</button></div>
  </>;

  if (phase === "empty") return <>
    {errorBox}
    <p className="eyebrow">오늘</p>
    <h2>오늘 보낼 카드가 없어요.</h2>
    <p className="lead">새 막힘이 기록되고 PC 학습 작업자가 카드를 만들면 여기에 나타나요.</p>
    <div className="panel soft">
      <div className="label">PC에서 할 일</div>
      <ol className="subtle" style={{ margin: 0, paddingLeft: 18 }}>
          <li>PC의 오늘 화면에서 지식 DB를 연결해 주세요.</li>
          <li>새 기록 읽고 카드 만들기를 눌러 학습을 준비해 주세요.</li>
      </ol>
    </div>
    <div className="actions"><a className="btn full" href="/ingest">PC 관제 화면 열기</a></div>
  </>;

  if (phase === "regen" && submitted) {
    const status = submitted.followUp?.status;
    const message = followUpMessage(status, submitted.followUp?.reason);
    const currentId = card?.id ?? null;
    return <>
      {errorBox}
      <p className="eyebrow">다음 세트 준비 · 피드백 “{submitted.feedback}”</p>
      {!status || status === "pending" ? <>
        <div className="panel soft"><div className="row" style={{ justifyContent: "flex-start" }}><span className="spinner" aria-hidden="true" />
          <div><div className="value">{message.title}</div><div className="subtle">{message.detail}</div></div></div></div>
        {dueReviews > 0 ? <div className="panel warm"><div className="label">예전에 배운 것들을 복습해볼까요?</div>
          <p className="subtle">기다리는 동안 만기 문항 {dueReviews}개를 풀 수 있어요. 새 카드가 준비되면 오늘 탭에서 이어 가세요.</p>
          <button type="button" className="btn primary full" onClick={onReview}>복습 문항 풀기 →</button></div> : null}
      </> : <>
        <h2>{message.title}</h2>
        <p className="lead">{message.detail}</p>
        {status === "queued"
          ? <div className="actions"><button type="button" className="btn primary full" onClick={() => void refreshCards((list) => nextCardIndex(list, currentId))}>저장된 다음 카드로 →</button></div>
          : status === "ready"
          ? <div className="actions"><button type="button" className="btn primary full" onClick={() => void refreshCards((list) => Math.max(0, list.findIndex((item) => item.id === submitted.followUp?.card_id)))}>새 카드로 이어 가기 →</button></div>
          : <div className="actions"><button type="button" className="btn primary full" disabled={busy} onClick={() => void retry("follow-up")}>다음 세트 다시 만들기</button>
            <button type="button" className="btn full" onClick={() => void refreshCards((list) => nextCardIndex(list, currentId))}>대기열의 다음 카드로 →</button></div>}
      </>}
    </>;
  }

  if (!card) return errorBox;

  if (phase === "card") return <>
    {errorBox}
    {offlineBox}
    <Steps phase={phase} />
    <h2>{card.title}</h2>
    <div className="pills"><span className="pill">약 5분</span><span className="pill gray">대기열 {selected + 1} / {cards.length}</span></div>
    <div className="panel soft">
      <div className="label">학습 이유 · 근거 기록</div>
      <p className="copy">{card.reason}</p>
      <p className="src" style={{ margin: "8px 0 0" }}><a href={obsidianLink(card.sourcePath)}>{card.sourcePath}</a></p>
    </div>
    <div className="panel">
      <div className="label">핵심 설명</div>
      <p className="copy">{card.explanation}</p>
      {card.example && <div className="example">{card.example}</div>}
    </div>
    <div className="actions"><button type="button" className="btn primary full" onClick={() => { setQuestionOpen(true); window.scrollTo(0, 0); }}>적용 문제 풀기 →</button></div>
    {cards.length > 1 && <div style={{ marginTop: 14 }}>
      <button type="button" className="btn ghost small" aria-expanded={showQueue} onClick={() => setShowQueue(!showQueue)}>{showQueue ? "대기열 접기" : `다른 카드 보기 (${cards.length}장)`}</button>
      {showQueue && <ul className="queue-list">{cards.map((item, index) => <li key={item.id}>
        <button type="button" aria-current={index === selected} onClick={() => selectCard(index)}>{index + 1}. {item.title}</button></li>)}</ul>}
    </div>}
  </>;

  if (phase === "question") return <>
    {errorBox}
    {offlineBox}
    <Steps phase={phase} />
    <h2>{card.knownCheck ? "이미 아는 개념인지 확인해 보세요." : "내 프로젝트 상황에 적용해 보세요."}</h2>
    <p className="lead" style={{ color: "var(--ink)", fontSize: 15 }}>{card.question}</p>
    <div className="field">
      <label htmlFor="answer">내 답 (짧게)</label>
      <textarea id="answer" value={answer} onChange={(e) => setAnswer(e.target.value)} rows={7} maxLength={4000} placeholder="정답을 고르는 게 아니라 직접 써 봅니다" />
      <span className="hint">{answer.length} / 4000</span>
    </div>
    <div className="actions">
      <button type="button" className="btn" onClick={() => setQuestionOpen(false)}>← 카드 다시 보기</button>
      <button type="button" className="btn primary" onClick={() => void submitAnswer()} disabled={!answer.trim() || busy}>답 내기</button>
    </div>
    <p className="subtle">답을 내면 평가 기준표와 모범 답안으로 바로 스스로 확인하고, AI 평가는 뒤이어 도착해요.</p>
  </>;

  if (phase === "check" && submitted) return <>
    {errorBox}
    <Steps phase={phase} />
    <h2>기준표로 먼저 확인해 보세요.</h2>
    <div className="panel"><div className="label">내 답</div><p className="copy">{answer}</p></div>
    <div className="panel soft"><div className="label">평가 기준표 · 꼭 들어가야 할 요소</div>
      <ul className="rubric">{card.rubric.map((item) => <li key={item}>{item}</li>)}</ul></div>
    <div className="panel"><div className="label">모범 답안</div><p className="copy">{card.modelAnswer}</p></div>
    <div className={`panel ${submitted.evaluationStatus === "done" ? "" : "warm"}`} aria-live="polite">
      <div className="label">AI 평가 (비동기)</div>
      {submitted.queued ? <p className="subtle" style={{ margin: 0 }}>PC에 연결되지 않아 답을 이 폰에 저장했어요. 연결되면 올리고 AI 평가를 받아요. 위의 기준표와 모범 답안으로 먼저 확인하세요.</p>
        : submitted.evaluationStatus === "pending" ? <div className="row" style={{ justifyContent: "flex-start" }}><span className="spinner" aria-hidden="true" /><span className="subtle">AI 평가 중 · 기다리지 않고 진행해도 돼요</span></div>
        : submitted.evaluationStatus === "failed" ? <p className="subtle" style={{ margin: 0 }}>평가에 실패했어요. 위의 기준표와 모범 답안으로 확인하세요.</p>
        : <EvaluationList evaluation={submitted.evaluation} />}
      {submitted.evaluationStatus === "done" && <Appeal submitted={submitted} open={appealOpen} setOpen={setAppealOpen} reason={appealReason} setReason={setAppealReason} onSend={() => void sendAppeal()} onRetry={() => void retry("appeal")} busy={busy} />}
    </div>
    {!card.knownCheck && card.task && <div className="panel soft"><div className="label">다음 작업 세션의 실행 task (선택)</div>
      <p className="copy">{card.task}</p>
      {taskChoice === "unset" ? <div className="actions"><button type="button" className="btn primary" disabled={busy} onClick={() => void chooseTask()}>이 task 해 보기</button>
        <button type="button" className="btn" onClick={() => setTaskChoice("skipped")}>이번에는 건너뛰기</button></div>
        : <p className="subtle">{taskChoice === "selected" ? taskQueued ? "선택을 이 폰에 저장했어요. PC에 연결되면 올려요." : "다음에 오늘 탭을 열면 결과를 물어볼게요." : "이번 task는 건너뛰었어요."}</p>}
    </div>}
    {card.knownCheck ? <>
      {submitted.knownCheck === "passed" && <div className="panel soft" role="status">확인 문제를 통과했어요. 이 개념은 학습함으로 기록하고 3일 뒤 복습하도록 예약했어요.</div>}
      {submitted.knownCheck === "failed" && <div className="panel warm" role="status">확인 문제를 통과하지 못했어요. 원래 카드를 다시 학습할 수 있어요.</div>}
      {submitted.evaluationStatus === "failed" && <div className="panel warm" role="status">평가를 마치지 못해 학습함으로 기록하지 않았어요. 다시 답해 주세요.</div>}
      {submitted.evaluationStatus !== "pending" && <div className="actions"><button type="button" className="btn primary full" onClick={() => void refreshCards(() => 0)}>대기열로 돌아가기 →</button></div>}
    </> : <div className="actions"><button type="button" className="btn primary full" disabled={!!card.task && taskChoice === "unset"} onClick={() => { setFeedbackOpen(true); window.scrollTo(0, 0); }}>피드백 남기기 →</button></div>}
  </>;

  if (phase === "feedback" && submitted) {
    const summary = evaluationSummary(submitted.evaluation);
    return <>
      {errorBox}
      <Steps phase={phase} />
      <h2>오늘 카드는 어땠나요?</h2>
      <p className="lead">이 선택이 다음 카드를 바꿉니다. “딱 좋음”이 아니면 다음 카드 세트를 다시 만들어요.</p>
      <div className="panel"><div className="label">오늘의 카드</div><div className="value">{card.title}</div>
        <p className="subtle" style={{ margin: "4px 0 0" }}>AI 평가 {submitted.queued ? "연결 뒤 받음" : submitted.evaluationStatus === "pending" ? "진행 중" : submitted.evaluationStatus === "failed" ? "실패" : summary ?? "완료"}</p></div>
      <div className="field">
        <label htmlFor="note">선택 메모</label>
        <input id="note" value={note} maxLength={1000} placeholder="예: 예시가 내 상황과 달랐다" onChange={(e) => setNote(e.target.value)} />
      </div>
      <div className="feedback-grid" role="group" aria-label="난이도 피드백">
        {FEEDBACK_CHOICES.map((value) => <button key={value} type="button" className={`btn ${pendingFeedback === value ? "primary" : ""}`} aria-pressed={pendingFeedback === value}
          onClick={() => { setPendingFeedback(value); if (value !== "도움 안 됨") setFeedbackReason(""); }}>{value}</button>)}
      </div>
      {pendingFeedback === "도움 안 됨" && <div className="panel warm" style={{ marginTop: 12 }}>
        <div className="label">무엇이 안 맞았나요? (하나 고르기)</div>
        <div className="choice-row">{UNHELPFUL_REASONS.map((value) => <button key={value} type="button" className={`btn small ${feedbackReason === value ? "selected" : ""}`} aria-pressed={feedbackReason === value} onClick={() => setFeedbackReason(value)}>{value}</button>)}</div>
      </div>}
      <div className="actions">
        <button type="button" className="btn" onClick={() => setFeedbackOpen(false)}>← 평가 다시 보기</button>
        <button type="button" className="btn primary" disabled={!pendingFeedback || (pendingFeedback === "도움 안 됨" && !feedbackReason) || busy} onClick={() => void sendFeedback()}>
          {pendingFeedback === "딱 좋음" ? "보내고 다음 카드로" : "피드백 보내기"}</button>
      </div>
    </>;
  }
  return errorBox;
}

function EvaluationList({ evaluation }: { evaluation: Evaluation | null }) {
  if (!evaluation) return <p className="subtle" style={{ margin: 0 }}>평가 결과가 비어 있어요.</p>;
  return <ul className="rubric">{evaluation.criteria.map((item) => <li key={item.criterion}>
    <div>{item.criterion}<small>{item.evidence}</small></div>
    <span className={`verdict ${verdictClass(item.status)}`}>{item.status}</span>
  </li>)}</ul>;
}

function Appeal(props: { submitted: AnswerState; open: boolean; setOpen: (v: boolean) => void; reason: string; setReason: (v: string) => void; onSend: () => void; onRetry: () => void; busy: boolean }) {
  const { submitted, open, setOpen, reason, setReason, onSend, onRetry, busy } = props;
  const appeal = submitted.appeal;
  if (appeal) {
    const label = appeal.status === "pending" ? "재평가 중…" : appeal.status === "deferred" ? "호출 한도로 재평가를 미뤘어요." : appeal.status === "failed" ? "재평가에 실패했어요." : "재평가 결과";
    return <div style={{ marginTop: 14 }}>
      <div className="label">평가 이의</div>
      <p className="quote" style={{ marginTop: 0 }}>{appeal.reason}</p>
      <div className="row" style={{ justifyContent: "flex-start" }}>{appeal.status === "pending" && <span className="spinner" aria-hidden="true" />}<span className="subtle">{label}</span></div>
      {(appeal.status === "deferred" || appeal.status === "failed") && <div className="actions"><button type="button" className="btn small" disabled={busy} onClick={onRetry}>재평가 다시 시도</button></div>}
      {appeal.evaluation && <div style={{ marginTop: 8 }}><EvaluationList evaluation={appeal.evaluation} /></div>}
    </div>;
  }
  if (!open) return <div className="actions" style={{ marginTop: 12 }}><button type="button" className="btn small" style={{ flex: "0 0 auto" }} onClick={() => setOpen(true)}>평가에 이의 달기</button></div>;
  return <div className="field" style={{ marginBottom: 0 }}>
    <label htmlFor="appeal">이의 이유</label>
    <textarea id="appeal" value={reason} maxLength={1000} rows={3} style={{ minHeight: 80 }} placeholder="예: 두 번째 기준은 답의 마지막 문장에 들어 있어요" onChange={(e) => setReason(e.target.value)} />
    <div className="choice-row">
      <button type="button" className="btn small" onClick={() => setOpen(false)}>취소</button>
      <button type="button" className="btn small primary" disabled={!reason.trim() || busy} onClick={onSend}>이의 보내기</button>
    </div>
    <span className="hint">이의는 평가 기준이 관대했는지 점검하는 데도 써요.</span>
  </div>;
}

/** PC에서는 vaultPath, 폰에서는 경로 없이 vaultConnected만 온다. */
interface PublicSettings { vaultPath?: string | null; vaultConnected?: boolean; aiTool: string; aiDailyLimit: number; prefetchCards: number }

function SettingsTab() {
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [error, setError] = useState("");
  const [counts, setCounts] = useState(offlineCounts);
  useEffect(() => {
    const update = () => setCounts(offlineCounts());
    window.addEventListener(OFFLINE_EVENT, update);
    return () => window.removeEventListener(OFFLINE_EVENT, update);
  }, []);
  useEffect(() => {
    apiFetch("/api/settings").then((r) => r.json()).then((body: { settings: PublicSettings }) => setSettings(body.settings))
      .catch(() => setError("설정을 불러오지 못했습니다."));
  }, []);
  return <>
    <p className="eyebrow">설정</p>
    <h2>지금 적용된 설정</h2>
    <p className="lead">폰에서는 설정을 읽기만 해요. 바꾸려면 PC의 <code>/ingest</code> → 설정 · 자료 연결에서 바꿔 주세요.</p>
    {error && <div className="panel alert" role="alert">{error}</div>}
    {settings && <div className="panel info-list">
      <div className="info-row"><span>볼트 연결</span><strong>{(settings.vaultConnected ?? Boolean(settings.vaultPath)) ? "연결됨" : "미설정"}</strong></div>
      <div className="info-row"><span>AI 실행 도구</span><strong>{settings.aiTool}</strong></div>
      <div className="info-row"><span>하루 호출 상한</span><strong>{settings.aiDailyLimit}회</strong></div>
      <div className="info-row"><span>미리 만들 카드 수</span><strong>{settings.prefetchCards}장</strong></div>
    </div>}
    <div className="panel soft" style={{ marginTop: 12 }}>
      <div className="label">오프라인 저장</div>
      <p className="subtle" style={{ margin: 0 }}>다음 카드 {OFFLINE_CARD_LIMIT}장과 PC에 아직 못 올린 답을 이 폰(이 주소·이 브라우저)에 저장해요. 지금 저장된 카드 {counts.cached}장 · 미전송 답변 {counts.unsent}개.</p>
    </div>
    <div className="panel soft" style={{ marginTop: 12 }}>
      <div className="label">준비 중 (1단계)</div>
      <p className="subtle" style={{ margin: 0 }}>하루 학습량·알림 시간은 1단계에서 붙어요. 이 폰의 연결 해제는 PC 관제 화면 → 기기에서 해요.</p>
    </div>
  </>;
}

/**
 * 카드 대기열을 PC에서 받아 이 폰에 저장한다. PC에 닿지 않으면 저장된 카드 가운데 아직 답하지 않은 것을 쓴다.
 * PC에서 받은 대기열에서도 미전송 답이 있는 카드는 빼서, 오프라인에서 답한 카드를 다시 보이지 않게 한다.
 */
async function loadCards(): Promise<{ cards: Card[]; offline: boolean }> {
  try {
    const res = await apiFetch("/api/cards");
    if (!res.ok) throw new Error(`status ${res.status}`);
    const data = await res.json() as { cards: Card[] };
    const answered = new Set(loadOutbox(localStorage).map((item) => item.cardId));
    const cards = data.cards.filter((card) => !answered.has(card.id));
    saveOfflineCards(localStorage, cards);
    notifyOffline();
    return { cards, offline: false };
  } catch {
    return { cards: offlineQueue(localStorage), offline: true };
  }
}
