import { useEffect, useState } from "react";

interface Settings {
  vaultPath: string | null;
  vaultScope: readonly string[];
  aiTool: "claude" | "codex";
  aiBinPath: string | null;
  aiDailyLimit: number;
  prefetchCards: number;
}

export function SettingsPage() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [message, setMessage] = useState("");
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    fetch("/api/settings").then((response) => response.json()).then((body: { settings: Settings }) => setSettings(body.settings))
      .catch(() => setMessage("설정을 불러올 수 없습니다."));
  }, []);
  async function save() {
    if (!settings) return;
    try {
      const response = await fetch("/api/settings", { method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ vaultPath: settings.vaultPath || null, aiTool: settings.aiTool, aiBinPath: settings.aiBinPath || null,
          aiDailyLimit: settings.aiDailyLimit, prefetchCards: settings.prefetchCards }) });
      const body = await response.json() as { settings?: Settings; error?: string };
      if (!response.ok || !body.settings) throw new Error(body.error ?? "저장 실패");
      setSettings(body.settings);
      setMessage("설정을 저장했습니다.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "저장 실패"); }
  }
  async function check() {
    setChecking(true);
    try {
      const response = await fetch("/api/settings/check", { method: "POST" });
      const body = await response.json() as { path?: string; version?: string; error?: string };
      setMessage(body.error ?? `연결 확인: ${body.path} · ${body.version}`);
    } catch { setMessage("실행 도구를 확인하지 못했습니다."); }
    finally { setChecking(false); }
  }
  return <main style={{ fontFamily: "system-ui, sans-serif", maxWidth: 720, margin: "2rem auto", padding: "0 1rem", lineHeight: 1.7 }}>
    <nav><a href="/">학습 카드</a></nav>
    <h1>자료 연결 · 설정</h1>
    {!settings ? <p>{message || "설정을 불러오는 중…"}</p> : <>
      <p>설정 변경과 실행 도구 확인은 PC의 localhost에서만 가능합니다.</p>
      <label>볼트 루트 경로<br /><input style={{ width: "100%" }} value={settings.vaultPath ?? ""} placeholder="절대 경로" onChange={(event) => setSettings({ ...settings, vaultPath: event.target.value || null })} /></label>
      <p>읽을 범위: <code>{settings.vaultScope.join("/, ")}/</code> 아래 Markdown 파일 (고정)</p>
      <label>AI 실행 도구<br /><select value={settings.aiTool} onChange={(event) => setSettings({ ...settings, aiTool: event.target.value as Settings["aiTool"] })}>
        <option value="claude">Claude</option><option value="codex">Codex</option></select></label><br />
      <label>실행 경로 덮어쓰기<br /><input style={{ width: "100%" }} value={settings.aiBinPath ?? ""} placeholder="자동 탐색" onChange={(event) => setSettings({ ...settings, aiBinPath: event.target.value || null })} /></label>
      <p>실행 도구를 확인하려면 먼저 설정을 저장하세요.</p>
      <label>하루 호출 상한<br /><input type="number" min="1" max="1000" value={settings.aiDailyLimit} onChange={(event) => setSettings({ ...settings, aiDailyLimit: Number(event.target.value) })} /></label><br />
      <label>미리 만들 카드 수<br /><input type="number" min="0" max="100" value={settings.prefetchCards} onChange={(event) => setSettings({ ...settings, prefetchCards: Number(event.target.value) })} /></label>
      <p><button onClick={() => void save()}>설정 저장</button> <button onClick={() => void check()} disabled={checking}>실행 도구 연결 확인</button></p>
      <p role="status">{message}</p>
    </>}
  </main>;
}
