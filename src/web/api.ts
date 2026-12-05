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
