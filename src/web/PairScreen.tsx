import { useEffect, useState } from "react";

import { type PairStatus, apiFetch, codeFromHash, defaultDeviceName, fetchPairStatus, setDeviceToken } from "./api.js";

/** 폰 첫 사용: 페어링 코드 입력 → PC 승인 대기 (명세 9·14장, docs/ux-flow.md 1.4) */
export function PairScreen({ status, onStatus }: { status: PairStatus; onStatus: (status: PairStatus) => void }) {
  const [code, setCode] = useState(() => codeFromHash(window.location.hash));
  const [name, setName] = useState(() => defaultDeviceName(navigator.userAgent));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // 승인을 기다리는 동안 2초마다 확인한다.
  useEffect(() => {
    if (status !== "pending") return;
    const timer = setInterval(() => { void fetchPairStatus().then((next) => { if (next !== "offline") onStatus(next); }); }, 2000);
    return () => clearInterval(timer);
  }, [status, onStatus]);

  async function pair() {
    if (busy || !/^\d{6}$/.test(code) || !name.trim()) return;
    setBusy(true);
    setError("");
    try {
      const response = await apiFetch("/api/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, name: name.trim() }) });
      const body = await response.json() as { token?: string; error?: string };
      if (!response.ok || !body.token) {
        setError(body.error === "too_many_pending" ? "승인을 기다리는 기기가 너무 많아요. PC에서 먼저 정리해 주세요."
          : "코드가 맞지 않거나 만료됐어요. PC에서 새 코드를 만들어 주세요.");
        return;
      }
      setDeviceToken(body.token);
      if (window.location.hash) history.replaceState(null, "", window.location.pathname);
      onStatus("pending");
    } catch { setError("PC에 연결하지 못했어요. 같은 와이파이인지, PC에서 폰 연결을 켰는지 확인해 주세요."); }
    finally { setBusy(false); }
  }

  if (status === "pending") return <>
    <p className="eyebrow">PC 연결 · 2/2</p>
    <h2>PC에서 승인해 주세요.</h2>
    <p className="lead">PC 관제 화면의 <strong>기기</strong>에 “{name}” 연결 요청이 떴어요. 승인하면 바로 오늘의 카드가 열려요.</p>
    <div className="panel soft"><div className="row" style={{ justifyContent: "flex-start" }}><span className="spinner" aria-hidden="true" /><span className="subtle">승인 기다리는 중…</span></div></div>
    <div className="actions"><button type="button" className="btn ghost small" onClick={() => { setDeviceToken(null); onStatus("unpaired"); }}>처음부터 다시 연결</button></div>
  </>;

  return <>
    <p className="eyebrow">PC 연결 · 1/2</p>
    <h2>{status === "revoked" ? "PC에서 연결이 해제됐어요." : "이 폰을 PC에 연결해요."}</h2>
    <p className="lead">PC 관제 화면 → <strong>기기</strong>에서 <strong>페어링 코드 만들기</strong>를 누르고, QR을 찍거나 6자리 코드를 넣어 주세요.</p>
    {error && <div className="panel alert" role="alert" style={{ marginBottom: 14 }}>{error}</div>}
    <div className="field">
      <label htmlFor="pair-code">페어링 코드 (6자리)</label>
      <input id="pair-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} placeholder="123456"
        onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} />
    </div>
    <div className="field">
      <label htmlFor="pair-name">이 기기 이름</label>
      <input id="pair-name" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
      <span className="hint">PC의 기기 목록에 이 이름으로 보여요.</span>
    </div>
    <div className="actions"><button type="button" className="btn primary full" disabled={busy || !/^\d{6}$/.test(code) || !name.trim()} onClick={() => void pair()}>연결 요청</button></div>
    <p className="subtle">집 밖에서는 PC 기기 화면의 Tailscale HTTPS 주소로 연결해요. 주소마다 연결이 따로라, 앞으로 쓸 주소에서 연결해 주세요.</p>
  </>;
}
