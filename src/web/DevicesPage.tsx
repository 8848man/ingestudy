import { useCallback, useEffect, useState } from "react";
import qrcode from "qrcode-generator";

interface Device { id: number; name: string; status: "pending" | "approved"; createdAt: string; approvedAt: string | null; lastSeenAt: string | null }
interface Network { enabled: boolean; listening: boolean; addresses: string[]; error: string | null }
interface Tailscale { available: boolean; serving: boolean; conflict: boolean; url: string | null; error: string | null }
interface DevicesState { network: Network | null; tailscale: Tailscale | null; code: { code: string; expiresAt: string } | null; devices: Device[] }

function QrCode({ text }: { text: string }) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  let d = "";
  for (let row = 0; row < count; row++) for (let col = 0; col < count; col++) if (qr.isDark(row, col)) d += `M${col + 4} ${row + 4}h1v1h-1z`;
  return <svg className="qr" viewBox={`0 0 ${count + 8} ${count + 8}`} role="img" aria-label="폰 연결 QR 코드" shapeRendering="crispEdges">
    <rect width="100%" height="100%" fill="#fff" /><path d={d} fill="#000" />
  </svg>;
}

function timeText(iso: string | null): string {
  if (!iso) return "아직 없음";
  return new Date(iso).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** PC `/ingest#devices` — Tailscale HTTPS·같은 네트워크 열기, 페어링 코드·QR, 기기 승인·해제 (명세 8·14장, docs/ux-flow.md 2.8) */
export function DevicesView() {
  const [state, setState] = useState<DevicesState | null>(null);
  const [address, setAddress] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => fetch("/api/devices").then(async (r) => {
    const body = await r.json() as DevicesState & { error?: string };
    if (!r.ok) throw new Error(body.error === "local_only" ? "기기 관리는 PC의 localhost에서만 할 수 있어요." : "기기 목록을 불러오지 못했어요.");
    setState(body);
    setError("");
  }).catch((e: unknown) => setError(e instanceof Error ? e.message : "기기 목록을 불러오지 못했어요.")), []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => { void load(); }, 3000);
    return () => clearInterval(timer);
  }, [load]);

  async function post(path: string, body?: unknown, method = "POST") {
    if (busy) return;
    setBusy(true);
    try {
      const r = await fetch(path, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
      if (!r.ok) setError("요청을 처리하지 못했어요. 목록을 새로 불러왔어요.");
    } catch { setError("PC 서버에 연결하지 못했어요."); }
    finally { setBusy(false); }
    // 같은 네트워크 열기는 서버가 잠깐 다시 열리므로 조금 뒤에 다시 읽는다.
    setTimeout(() => { void load(); }, path.endsWith("/network") ? 800 : 0);
  }

  const network = state?.network;
  const tailscale = state?.tailscale;
  // Tailscale HTTPS 주소를 먼저, 같은 와이파이 주소는 그 뒤에.
  const addresses = [...(tailscale?.url ? [tailscale.url] : []), ...(network?.listening ? network.addresses : [])];
  const url = addresses[address] ?? addresses[0] ?? null;
  const pending = state?.devices.filter((d) => d.status === "pending") ?? [];
  const approved = state?.devices.filter((d) => d.status === "approved") ?? [];

  return <div className="settings">
    <header className="page-head">
      <p className="eyebrow">기기</p>
      <h1>폰 연결</h1>
      <p>같은 와이파이의 폰을 이 PC에 연결합니다. 폰은 승인한 뒤에만 카드와 답을 주고받고, 여기서 언제든 해제할 수 있어요.</p>
    </header>
    {error && <div className="panel alert" role="alert" style={{ marginBottom: 16 }}>{error}</div>}
    {!state ? <p className="subtle">불러오는 중…</p> : <>
      <section className="card-panel">
        <h2>① 어디서나 연결 · Tailscale (권장)</h2>
        <p className="subtle" style={{ margin: 0 }}>폰과 PC가 같은 Tailscale 계정에 로그인돼 있으면 집 밖에서도 HTTPS 주소로 연결돼요. 내 Tailscale 기기끼리만 열리고 공용 인터넷에는 열지 않아요. HTTPS라서 PC가 꺼져 있어도 폰에서 앱 화면이 열려요.</p>
        {!tailscale ? <p className="subtle">이 서버에서는 쓸 수 없어요.</p> : !tailscale.available ? <p className="subtle">{tailscale.error ?? "Tailscale을 찾지 못했어요."} PC와 폰에 Tailscale을 설치하고 같은 계정으로 로그인해 주세요.</p> : <>
          <div className="row" style={{ justifyContent: "flex-start", marginTop: 12, gap: 12 }}>
            <button type="button" className={`btn ${tailscale.serving ? "" : "primary"}`} disabled={busy || tailscale.conflict} onClick={() => void post("/api/devices/tailscale", { enabled: !tailscale.serving })}>
              {tailscale.serving ? "Tailscale 연결 끄기" : "Tailscale 연결 켜기"}</button>
            <span className="subtle">{tailscale.serving ? "HTTPS 주소로 열려 있어요." : tailscale.conflict ? "이 PC의 Tailscale HTTPS(443)를 다른 곳에서 쓰고 있어 건드리지 않았어요." : "꺼져 있어요."}</span>
          </div>
          {tailscale.error && <p className="subtle" role="alert">{tailscale.error}</p>}
        </>}
      </section>

      <section className="card-panel">
        <h2>② 같은 와이파이에서만 · HTTP</h2>
        <p className="subtle" style={{ margin: 0 }}>켜면 같은 네트워크의 기기가 이 PC의 Ingestudy 화면을 열 수 있어요. 데이터는 승인한 기기만 받습니다. 공용 인터넷에는 열지 않아요.</p>
        <div className="row" style={{ justifyContent: "flex-start", marginTop: 12, gap: 12 }}>
          <button type="button" className={`btn ${network?.enabled ? "" : "primary"}`} disabled={busy || !network} onClick={() => void post("/api/devices/network", { enabled: !network?.enabled })}>
            {network?.enabled ? "폰 연결 끄기" : "폰 연결 켜기"}</button>
          <span className="subtle">{!network ? "이 서버에서는 바꿀 수 없어요." : network.listening ? "같은 와이파이에 열려 있어요." : network.enabled ? "여는 중…" : "이 PC에서만 열려 있어요."}</span>
        </div>
        {network?.error && <p className="subtle" role="alert">열지 못했어요: {network.error}</p>}
        {network?.listening && network.addresses.length === 0 && <p className="subtle">이 PC의 와이파이 주소를 찾지 못했어요. 네트워크 연결을 확인해 주세요.</p>}
        {network?.listening && <p className="subtle">처음 켤 때 Windows 방화벽이 묻으면 <strong>개인 네트워크</strong>만 허용해 주세요.</p>}
      </section>

      {url && <section className="card-panel">
        <h2>③ 폰에서 열기</h2>
        {!state.code ? <>
          <p className="subtle" style={{ margin: 0 }}>코드를 만들면 10분 동안 한 번 쓸 수 있어요.</p>
          <div className="actions"><button type="button" className="btn primary" disabled={busy} onClick={() => void post("/api/devices/code")}>페어링 코드 만들기</button></div>
        </> : <div className="pair-box">
          <QrCode text={`${url}#pair=${state.code.code}`} />
          <div>
            <p className="subtle" style={{ margin: 0 }}>폰 카메라로 QR을 찍거나, 폰 브라우저에서 아래 주소를 열고 코드를 넣어 주세요.</p>
            <p className="pair-code" aria-label="페어링 코드">{state.code.code.slice(0, 3)} {state.code.code.slice(3)}</p>
            <p><code>{url}</code></p>
            {addresses.length > 1 && <p className="subtle">주소가 안 열리면 <button type="button" className="btn ghost small" onClick={() => setAddress((address + 1) % addresses.length)}>다른 주소 보기</button></p>}
            <p className="subtle">주소마다 연결이 따로예요. 폰에서 쓸 주소(가능하면 Tailscale HTTPS) 하나로 연결하고, 홈 화면에 추가했다면 그 아이콘으로 연 화면에서 연결해 주세요.</p>
            <p className="subtle">{timeText(state.code.expiresAt)}까지 유효 · <button type="button" className="btn ghost small" disabled={busy} onClick={() => void post("/api/devices/code", undefined, "DELETE")}>코드 지우기</button></p>
          </div>
        </div>}
      </section>}

      {pending.length > 0 && <section className="card-panel" aria-live="polite">
        <h2>④ 승인 기다리는 기기</h2>
        <p className="subtle" style={{ margin: 0 }}>방금 내 폰에서 요청한 것이 맞을 때만 승인하세요.</p>
        <ul className="device-list">{pending.map((d) => <li key={d.id}>
          <div><strong>{d.name}</strong><small>요청 {timeText(d.createdAt)}</small></div>
          <div className="choice-row">
            <button type="button" className="btn small" disabled={busy} onClick={() => void post(`/api/devices/${d.id}/revoke`)}>거절</button>
            <button type="button" className="btn small primary" disabled={busy} onClick={() => void post(`/api/devices/${d.id}/approve`)}>승인</button>
          </div>
        </li>)}</ul>
      </section>}

      <section className="card-panel">
        <h2>연결된 기기</h2>
        {approved.length === 0 ? <p className="subtle" style={{ margin: 0 }}>아직 연결된 기기가 없어요.</p>
          : <ul className="device-list">{approved.map((d) => <li key={d.id}>
            <div><strong>{d.name}</strong><small>승인 {timeText(d.approvedAt)} · 마지막 접속 {timeText(d.lastSeenAt)}</small></div>
            <button type="button" className="btn small" disabled={busy} onClick={() => { if (confirm(`${d.name} 연결을 해제할까요? 다시 쓰려면 새로 페어링해야 해요.`)) void post(`/api/devices/${d.id}/revoke`); }}>해제</button>
          </li>)}</ul>}
      </section>
    </>}
  </div>;
}
