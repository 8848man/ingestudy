import { useEffect, useState } from "react";

import { SettingsView } from "./SettingsPage.js";
import { DevicesView } from "./DevicesPage.js";
import { FirstRun } from "./FirstRun.js";
import { PreparePanel } from "./PreparePanel.js";
import { type Card, CATEGORY_LABELS, categoryLabel, isLearningCategory, obsidianLink } from "./studyFlow.js";
import { useHealth } from "./useHealth.js";
import { LOCAL_ONLY_MESSAGE, localPcUrl } from "./api.js";

type View = "today" | "devices" | "settings";

interface Incident {
  id: string;
  kind: string;
  projectSlug: string;
  month: string;
  occurredOn: string | null;
  issueId: string | null;
  quote: string;
  sourcePath: string;
  category: string | null;
}

/** 명세 8장 순서의 메뉴. 구현되지 않은 메뉴는 단계만 표시한다(docs/ux-flow.md 2.1). */
const PLANNED: Array<{ ico: string; label: string; stage: string }> = [
  { ico: "⇣", label: "흡수", stage: "2단계" },
  { ico: "◇", label: "지도", stage: "4단계" },
  { ico: "▥", label: "측정", stage: "3단계" },
  { ico: "▦", label: "주간 정리", stage: "3단계" },
  { ico: "◎", label: "목표", stage: "4단계" },
];

function viewFromHash(): View {
  return window.location.hash === "#settings" ? "settings" : window.location.hash === "#devices" ? "devices" : "today";
}

/** PC 흡수·관제 화면 `/ingest` */
export function IngestPage() {
  const [view, setView] = useState<View>(viewFromHash);
  const [openCount, setOpenCount] = useState<number | null>(null);
  const [skipped, setSkipped] = useState(() => localStorage.getItem("first-run-skipped") === "yes");
  const { connection, vaultConfigured } = useHealth();
  useEffect(() => {
    const onHash = () => setView(viewFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  return <div className="app">
    <aside className="sidebar">
      <div className="brand"><span className="brand-icon">↗</span>Ingestudy</div>
      <nav className="side-nav" aria-label="관제 메뉴">
        <a href="#today" className={view === "today" ? "active" : ""} aria-current={view === "today" ? "page" : undefined}><span className="ico">▤</span>오늘{openCount ? <span className="count">{openCount}</span> : null}</a>
        {PLANNED.map((item) => <span key={item.label} aria-disabled="true" title={`${item.stage} 예정`}><span className="ico">{item.ico}</span>{item.label}<span className="stage">{item.stage}</span></span>)}
        <a href="#devices" className={view === "devices" ? "active" : ""} aria-current={view === "devices" ? "page" : undefined}><span className="ico">▣</span>기기 · 폰 연결</a>
        <a href="#settings" className={view === "settings" ? "active" : ""} aria-current={view === "settings" ? "page" : undefined}><span className="ico">⚙</span>설정 · 자료 연결</a>
      </nav>
      <div className="side-bottom">
        <div><span className={`dot ${connection === "offline" || connection === "unauthorized" ? "off" : connection === "checking" ? "wait" : ""}`} style={{ marginRight: 6 }} />{connection === "online" ? "PC 서버 실행 중" : connection === "offline" ? "서버에 연결 안 됨" : connection === "unauthorized" ? "이 주소에서는 쓸 수 없음" : "확인 중"}</div>
        <a href="/study">폰 학습 화면 열기 ↗</a>
      </div>
    </aside>
    <main className="page">
      {connection === "unauthorized" ? <LocalOnlyNotice />
        : view === "today" && vaultConfigured === false && !skipped ? <FirstRun onSkip={() => { localStorage.setItem("first-run-skipped", "yes"); setSkipped(true); }} />
        : view === "devices" ? <DevicesView />
        : view === "today" ? <>{vaultConfigured === false && <div className="notice" style={{ marginBottom: 16 }}>지식 DB가 연결되지 않았습니다. <button className="btn small" type="button" onClick={() => setSkipped(false)}>연결하기</button></div>}<TodayView vaultConfigured={vaultConfigured} onCount={setOpenCount} /></> : <SettingsView />}
    </main>
  </div>;
}

/** PC 밖 주소로 `/ingest`를 열어 401을 받았을 때: 서버 꺼짐이 아니라 주소 문제임을 알린다(ISSUE-031). */
function LocalOnlyNotice() {
  const url = localPcUrl(window.location);
  return <section className="card-panel" role="alert">
    <div className="panel-head"><div><h2>이 주소에서는 PC 화면을 쓸 수 없어요</h2></div></div>
    <div className="panel-body">
      <p>{LOCAL_ONLY_MESSAGE}</p>
      {url ? <div className="actions"><a className="btn primary" href={url}>{url} 로 열기</a></div>
        : <p className="subtle">PC에서 Ingestudy를 켤 때 터미널에 보이는 <code>http://127.0.0.1:포트</code> 주소 뒤에 <code>/ingest</code>를 붙여 열어 주세요.</p>}
      <p className="subtle">폰에서 학습하려면 <a href="/study">폰 학습 화면</a>을 여세요.</p>
    </div>
  </section>;
}

const FILTERS = ["all", ...Object.keys(CATEGORY_LABELS), "none"] as const;
type Filter = (typeof FILTERS)[number];

function TodayView({ vaultConfigured, onCount }: { vaultConfigured: boolean | null; onCount: (n: number) => void }) {
  const [incidents, setIncidents] = useState<Incident[] | null>(null);
  const [cards, setCards] = useState<Card[] | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [error, setError] = useState("");
  useEffect(() => {
    const getJson = <T,>(path: string) => fetch(path).then((r) => {
      if (r.status === 401) throw new Error(LOCAL_ONLY_MESSAGE);
      return r.ok ? r.json() as Promise<T> : Promise.reject(new Error("bad"));
    });
    Promise.all([
      getJson<{ incidents: Incident[] }>("/api/incidents"),
      getJson<{ cards: Card[] }>("/api/cards"),
    ]).then(([i, c]) => {
      setIncidents(i.incidents); setCards(c.cards);
      onCount(i.incidents.filter((item) => isLearningCategory(item.category)).length);
    }).catch((e: unknown) => setError(e instanceof Error && e.message === LOCAL_ONLY_MESSAGE ? LOCAL_ONLY_MESSAGE
      : "기록을 불러오지 못했습니다. 서버가 켜져 있는지 확인하세요."));
  }, [onCount]);

  const list = incidents ?? [];
  const learning = list.filter((item) => isLearningCategory(item.category)).length;
  const unclassified = list.filter((item) => !item.category).length;
  const shown = list.filter((item) => filter === "all" ? true : filter === "none" ? !item.category : item.category === filter);
  const countOf = (f: Filter) => f === "all" ? list.length : f === "none" ? unclassified : list.filter((item) => item.category === f).length;

  return <>
    <header className="page-head">
      <p className="eyebrow">오늘 · 흡수와 관제</p>
      <h1>기록에서 뽑은 막힘과 오늘의 카드</h1>
      <p>볼트의 <code>projects/</code>·<code>wiki/</code> 기록에서 뽑은 막힘(Incident)과 분류 제안, 폰으로 보낼 카드 대기열입니다. 분류는 AI 제안이며 원문은 볼트에만 있습니다.</p>
    </header>
    {error && <div className="panel alert" role="alert" style={{ marginBottom: 16 }}>{error}</div>}
    <div className="stats">
      <div className="stat"><div className="label">뽑은 막힘</div><div className="num">{incidents ? list.length : "—"}</div><div className="hint subtle">미분류 {unclassified}</div></div>
      <div className="stat"><div className="label">학습 후보 분류</div><div className="num">{incidents ? learning : "—"}</div><div className="hint subtle">개념 부족 · 도구 사용법</div></div>
      <div className="stat"><div className="label">카드 대기열</div><div className="num">{cards ? cards.length : "—"}</div><div className="hint subtle">폰에서 학습할 카드</div></div>
      <div className="stat"><div className="label">볼트 연결</div><div className="num" style={{ fontSize: 20, marginTop: 10 }}>{vaultConfigured === null ? "—" : vaultConfigured ? "연결됨" : "미설정"}</div><div className="hint subtle">{vaultConfigured === false ? <a href="#settings">설정에서 경로 넣기</a> : "읽기 전용"}</div></div>
    </div>
    <div className="dashboard">
      <section className="card-panel">
        <div className="panel-head"><div>
          <h2>막힘 기록 · 학습 후보</h2>
          <p className="subtle">개념 부족·도구 사용법은 학습 후보, 절차 누락은 스킬 후보, 결정 대기는 결정 카드 후보가 됩니다(명세 4.1). 채택·보류·버림은 2단계에서 붙습니다.</p>
        </div></div>
        <div className="filter" role="group" aria-label="분류 필터">
          {FILTERS.map((f) => <button key={f} type="button" className={`btn small ${filter === f ? "selected" : ""}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f === "all" ? "전체" : f === "none" ? "미분류" : CATEGORY_LABELS[f]} {countOf(f)}</button>)}
        </div>
        <div className="panel-body">
          {!incidents ? <p className="subtle">불러오는 중…</p> : shown.length === 0 ? <p className="subtle">{list.length === 0 ? "아직 뽑은 막힘이 없습니다. 오른쪽 '다음에 할 일'을 따라 볼트를 읽어 주세요." : "이 분류의 막힘이 없습니다."}</p>
            : shown.map((item) => <article key={item.id} className="incident">
              <div className="meta">
                <span className={`pill ${!item.category ? "gray" : isLearningCategory(item.category) ? "" : "amber"}`}>{categoryLabel(item.category)}</span>
                <span>{item.occurredOn ?? item.month} · {item.projectSlug}</span>
                {item.issueId && <span className="pill gray">{item.issueId}</span>}
                <span className="pill gray">{item.kind === "resolved_issue" ? "해결된 이슈" : "작업 방식 메모"}</span>
              </div>
              <p className="quote">{item.quote}</p>
              <a className="src" href={obsidianLink(item.sourcePath)}>{item.sourcePath}</a>
            </article>)}
        </div>
      </section>
      <div>
        <section className="card-panel">
          <div className="panel-head"><div><h2>오늘 카드 상태</h2><p className="subtle">폰은 대기열에서 꺼내 보여 주기만 합니다.</p></div></div>
          <div className="panel-body">
            {!cards ? <p className="subtle">불러오는 중…</p> : cards.length === 0 ? <p className="subtle">대기열이 비어 있습니다.</p>
              : <ol className="subtle" style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 6 }}>{cards.slice(0, 7).map((card) => <li key={card.id} style={{ color: "var(--ink)" }}>{card.title}</li>)}</ol>}
            {cards && cards.length > 7 && <p className="subtle">외 {cards.length - 7}장</p>}
            <div className="actions"><a className="btn primary full" href="/study">폰 학습 화면 열기 →</a></div>
          </div>
        </section>
        <section className="card-panel">
          <div className="panel-head"><div><h2>다음에 할 일</h2><p className="subtle">하루 1회 배치로 돌립니다(호출 상한).</p></div></div>
          <div className="panel-body">
            <ol className="subtle" style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 6 }}>
              <li>{vaultConfigured ? "볼트 경로 설정됨" : <><a href="#settings">설정</a>에서 볼트 경로 넣기</>}</li>
              <li>학습 준비 버튼으로 새 기록 읽기와 카드 만들기{unclassified ? ` · 미분류 ${unclassified}건` : ""}</li>
            </ol>
          </div>
        </section>
        {vaultConfigured && <PreparePanel />}
        <div className="notice" style={{ marginTop: 16 }}>폰은 <a href="#devices">기기</a>에서 연결합니다. 결정 카드(4단계), 주간 정리(3단계)는 아직 없습니다.</div>
      </div>
    </div>
  </>;
}
