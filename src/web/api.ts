/** 폰 기기 토큰을 붙여 PC 서버 API를 부른다(명세 14장). PC(localhost)에서는 토큰이 없어도 된다. */

const TOKEN_KEY = "ingestudy-device-token";
export const UNAUTHORIZED_EVENT = "ingestudy:unauthorized";

export function deviceToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}

export function setDeviceToken(token: string | null): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = deviceToken();
  const headers = new Headers(init.headers);
  if (token) headers.set("authorization", `Bearer ${token}`);
  const response = await fetch(path, { ...init, headers });
  if (response.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  return response;
}

export type PairStatus = "checking" | "local" | "unpaired" | "pending" | "approved" | "revoked" | "offline";

export async function fetchPairStatus(): Promise<PairStatus> {
  try {
    const response = await apiFetch("/api/devices/me");
    if (!response.ok) return "offline";
    const body = await response.json() as { local: boolean; status: PairStatus };
    return body.local ? "local" : body.status;
  } catch { return "offline"; }
}

/** 주소의 `#pair=123456`에서 코드를 꺼낸다(QR로 열었을 때). */
export function codeFromHash(hash: string): string {
  const match = /(?:^#|&)pair=(\d{6})/.exec(hash);
  return match ? match[1]! : "";
}

/** 폰 이름 기본값. 사용자가 고칠 수 있다. */
export function defaultDeviceName(userAgent: string): string {
  if (/iPhone/.test(userAgent)) return "iPhone";
  if (/iPad/.test(userAgent)) return "iPad";
  if (/Android/.test(userAgent)) return "Android 폰";
  return "내 폰";
}

/**
 * PC 관제 화면(`/ingest`)은 이 PC의 `127.0.0.1`로 열어야 API를 쓸 수 있다(명세 14장).
 * 같은 네트워크 주소(192.168.x·100.x·ts.net)로 열면 PC 밖 요청이 되어 401을 받는다.
 * 지금 주소의 포트로 `127.0.0.1` 주소를 만든다. HTTPS 프록시(Tailscale) 주소처럼 서버 포트를 알 수 없으면 null.
 */
export function localPcUrl(location: { protocol: string; port: string; pathname: string; hash: string }): string | null {
  if (location.protocol !== "http:" || !location.port) return null;
  return `http://127.0.0.1:${location.port}${location.pathname}${location.hash}`;
}

export const LOCAL_ONLY_MESSAGE = "이 주소에서는 PC 화면을 쓸 수 없어요. 같은 네트워크 주소로 열면 PC 밖 기기로 보여 기록을 받을 수 없습니다. 이 PC에서 127.0.0.1 주소로 열어 주세요.";
