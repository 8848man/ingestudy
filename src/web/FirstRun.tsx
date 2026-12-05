import { useEffect, useState } from "react";
import { PreparePanel } from "./PreparePanel.js";

interface Settings { vaultPath: string | null; obsidianDiscoveryAllowed: boolean; aiTool: "claude" | "codex"; aiBinPath: string | null; aiDailyLimit: number; prefetchCards: number }
interface Check { status: "ready" | "empty" | "different_structure" | "unavailable"; count: number }
const labels = { ready: "바로 쓸 수 있음", empty: "기록 없음", different_structure: "구조가 다름", unavailable: "쓸 수 없음" };
function writable(settings: Settings) {
  return { vaultPath: settings.vaultPath, obsidianDiscoveryAllowed: settings.obsidianDiscoveryAllowed, aiTool: settings.aiTool,
    aiBinPath: settings.aiBinPath, aiDailyLimit: settings.aiDailyLimit, prefetchCards: settings.prefetchCards };
}

export function FirstRun({ onSkip }: { onSkip: () => void }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [candidates, setCandidates] = useState<string[]>([]);
  const [path, setPath] = useState("");
  const [check, setCheck] = useState<Check | null>(null);
  const [message, setMessage] = useState("");
  const [connected, setConnected] = useState(false);
  useEffect(() => { void fetch("/api/settings").then((r) => r.json()).then((body: { settings: Settings }) => setSettings(body.settings)); }, []);
  useEffect(() => { void fetch("/api/vault/candidates").then((r) => r.json()).then((body: { candidates: string[] }) => setCandidates(body.candidates)); }, [settings?.obsidianDiscoveryAllowed]);
  async function allow() {
    if (!settings) return;
    const next = { ...settings, obsidianDiscoveryAllowed: !settings.obsidianDiscoveryAllowed };
    const response = await fetch("/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(writable(next)) });
    if (response.ok) setSettings((await response.json() as { settings: Settings }).settings);
    else setMessage("허락 설정을 저장하지 못했습니다.");
  }
  async function inspect(value = path) {
    setPath(value); setCheck(null);
    const response = await fetch("/api/vault/check", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: value }) });
    if (response.ok) setCheck(await response.json() as Check);
    else setMessage("폴더를 검사하지 못했습니다. 절대 경로를 입력해 주세요.");
  }
  async function connect() {
    if (!settings || !check || check.status !== "ready") return;
    const response = await fetch("/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(writable({ ...settings, vaultPath: path })) });
    if (response.ok) { setConnected(true); setMessage("지식 DB를 연결했습니다."); }
    else setMessage("연결을 저장하지 못했습니다.");
  }
  async function checkTool() {
    const response = await fetch("/api/settings/check", { method: "POST" });
    const body = await response.json() as { error?: string; version?: string };
    setMessage(body.error ?? `AI 도구 확인: ${body.version ?? "연결됨"}`);
  }
  return <div className="settings">
    <header className="page-head"><p className="eyebrow">첫 실행 · ① 지식 DB 연결 → ② AI 도구 확인 → ③ 첫 학습 준비</p><h1>기존에 사용하는 지식 DB가 있나요?</h1><p>있다면 연결해 주세요. 없으면 새 볼트 만들기는 추후 지원합니다.</p></header>
    <section className="card-panel"><h2>① 지식 DB 연결</h2><p className="subtle">볼트는 읽기 전용입니다. 검사에서는 projects/·wiki/ 아래 Markdown 건수만 셉니다.</p>
      <p className="subtle">Obsidian 앱 설정 파일을 읽으면 등록된 볼트 경로 목록을 후보로 보여 줄 수 있습니다. 경로 외 설정은 저장하지 않습니다.</p>
      <button type="button" className="btn" onClick={() => void allow()}>{settings?.obsidianDiscoveryAllowed ? "Obsidian 설정 읽기 허락 거두기" : "Obsidian 설정 읽기 허락"}</button>
      <div className="field"><label htmlFor="vault-path">볼트 폴더 경로</label><input id="vault-path" value={path} onChange={(e) => { setPath(e.target.value); setCheck(null); }} placeholder="절대 경로 직접 입력" /></div>
      {candidates.length > 0 && <div className="choice-row">{candidates.map((candidate) => <button className="btn small" type="button" key={candidate} onClick={() => void inspect(candidate)}>{candidate}</button>)}</div>}
      <div className="actions"><button className="btn" type="button" onClick={() => void inspect()}>경로 검사</button><button className="btn primary" type="button" disabled={check?.status !== "ready"} onClick={() => void connect()}>이 볼트 연결</button></div>
      {check && <p role="status">{labels[check.status]} · 읽을 기록 {check.count}건</p>}
    </section>
    {connected && <section className="card-panel" style={{ padding: 20 }}><h2>② AI 도구 확인</h2><p className="subtle">설정된 로컬 실행 도구를 확인합니다. 도구를 바꾸려면 <a href="#settings">설정 · 자료 연결</a>을 여세요.</p><button className="btn" type="button" onClick={() => void checkTool()}>AI 도구 확인</button></section>}
    {connected && <PreparePanel />}
    {message && <p role="status">{message}</p>}
    <button className="btn" type="button" onClick={onSkip}>나중에 할게요</button>
  </div>;
}
