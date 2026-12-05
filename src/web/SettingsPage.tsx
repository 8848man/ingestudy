import { useEffect, useState } from "react";

interface Settings {
  vaultPath: string | null;
  obsidianDiscoveryAllowed: boolean;
  vaultScope: readonly string[];
  aiTool: "claude" | "codex";
  aiBinPath: string | null;
  aiDailyLimit: number;
  prefetchCards: number;
}

type Message = { kind: "ok" | "err"; text: string } | null;

/** PC `/ingest#settings` — 설정 · 자료 연결 (docs/ux-flow.md 2.3) */
export function SettingsView() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    fetch("/api/settings").then((response) => response.json()).then((body: { settings: Settings }) => setSettings(body.settings))
      .catch(() => setMessage({ kind: "err", text: "설정을 불러올 수 없습니다." }));
  }, []);
  async function save() {
    if (!settings) return;
    setSaving(true);
    try {
      const response = await fetch("/api/settings", { method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ vaultPath: settings.vaultPath || null, obsidianDiscoveryAllowed: settings.obsidianDiscoveryAllowed, aiTool: settings.aiTool, aiBinPath: settings.aiBinPath || null,
          aiDailyLimit: settings.aiDailyLimit, prefetchCards: settings.prefetchCards }) });
      const body = await response.json() as { settings?: Settings; error?: string };
      if (!response.ok || !body.settings) throw new Error(body.error === "local_only" ? "설정 변경은 PC의 localhost에서만 할 수 있습니다." : body.error ?? "저장 실패");
      setSettings(body.settings);
      setMessage({ kind: "ok", text: "설정을 저장했습니다." });
    } catch (error) { setMessage({ kind: "err", text: error instanceof Error ? error.message : "저장 실패" }); }
    finally { setSaving(false); }
  }
  async function check() {
    setChecking(true);
    try {
      const response = await fetch("/api/settings/check", { method: "POST" });
      const body = await response.json() as { path?: string; version?: string; error?: string };
      setMessage(body.error ? { kind: "err", text: body.error === "local_only" ? "연결 확인은 PC의 localhost에서만 할 수 있습니다." : body.error }
        : { kind: "ok", text: `연결 확인: ${body.path} · ${body.version}` });
    } catch { setMessage({ kind: "err", text: "실행 도구를 확인하지 못했습니다." }); }
    finally { setChecking(false); }
  }
  return <div className="settings">
    <header className="page-head">
      <p className="eyebrow">설정 · 자료 연결</p>
      <h1>볼트와 학습 작업자 연결</h1>
      <p>볼트에서 읽을 범위와 AI 실행 도구를 정합니다. 설정 변경과 실행 도구 확인은 PC의 localhost에서만 됩니다.</p>
    </header>
    {!settings ? <p className="subtle">{message?.text ?? "설정을 불러오는 중…"}</p> : <>
      <section className="card-panel">
        <h2>자료 연결</h2>
        <p className="subtle" style={{ margin: 0 }}>볼트는 원본, 앱은 파생본입니다. 볼트는 읽기만 합니다.</p>
        <div className="field">
          <label htmlFor="vault">볼트 루트 경로</label>
          <input id="vault" value={settings.vaultPath ?? ""} placeholder="절대 경로" onChange={(event) => setSettings({ ...settings, vaultPath: event.target.value || null })} />
          <span className="hint">경로를 저장한 뒤 오늘 화면의 학습 준비 버튼으로 새 기록을 읽으세요.</span>
        </div>
        <ul className="scope-list">
          <li><span>읽는 범위</span><span>{settings.vaultScope.map((scope) => <code key={scope} style={{ marginRight: 6 }}>{scope}/</code>)}아래 <code>.md</code>만 (고정)</span></li>
          <li><span>읽지 않음</span><span><code>raw/</code> <code>reviews/</code> 숨김 폴더</span></li>
          <li><span>쓰기</span><span>사람이 확인한 주간 요약 1건 제출만 (3단계)</span></li>
          <li><span>마지막 읽은 시각</span><span className="subtle">준비 중 (2단계)</span></li>
        </ul>
      </section>
      <section className="card-panel">
        <h2>AI 실행 (학습 작업자)</h2>
        <p className="subtle" style={{ margin: 0 }}>로컬 실행 도구를 헤드리스로 부릅니다. API 키는 쓰지 않습니다. 한도에 걸리거나 실패하면 다음 배치로 미룹니다.</p>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="tool">실행 도구</label>
            <select id="tool" value={settings.aiTool} onChange={(event) => setSettings({ ...settings, aiTool: event.target.value as Settings["aiTool"] })}>
              <option value="claude">Claude (claude -p)</option><option value="codex">Codex (codex exec)</option></select>
          </div>
          <div className="field">
            <label htmlFor="limit">하루 호출 상한</label>
            <input id="limit" type="number" min="1" max="1000" value={settings.aiDailyLimit} onChange={(event) => setSettings({ ...settings, aiDailyLimit: Number(event.target.value) })} />
          </div>
          <div className="field">
            <label htmlFor="prefetch">미리 만들 카드 수</label>
            <input id="prefetch" type="number" min="0" max="100" value={settings.prefetchCards} onChange={(event) => setSettings({ ...settings, prefetchCards: Number(event.target.value) })} />
          </div>
        </div>
        <div className="field" style={{ marginBottom: 0 }}>
          <label htmlFor="bin">실행 경로 덮어쓰기</label>
          <input id="bin" value={settings.aiBinPath ?? ""} placeholder="비우면 자동 탐색" onChange={(event) => setSettings({ ...settings, aiBinPath: event.target.value || null })} />
          <span className="hint">연결 확인은 저장된 설정으로 합니다. 바꿨다면 먼저 저장하세요. 확인은 경로와 버전만 보고 AI 작업을 부르지 않습니다.</span>
        </div>
      </section>
      <div className="sticky-actions">
        <button type="button" className="btn primary" onClick={() => void save()} disabled={saving}>{saving ? "저장 중…" : "설정 저장"}</button>
        <button type="button" className="btn" onClick={() => void check()} disabled={checking}>{checking ? "확인 중…" : "실행 도구 연결 확인"}</button>
        <span role="status" className={message?.kind === "err" ? "status-err" : "status-ok"} style={{ fontSize: 13 }}>{message?.text}</span>
      </div>
      <div className="notice" style={{ marginTop: 16 }}>학습량·알림 시간(1단계)과 이웃 프로젝트 입력(3단계 이후)은 아직 없습니다.</div>
    </>}
  </div>;
}
