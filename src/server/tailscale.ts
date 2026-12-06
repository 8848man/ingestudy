import { execFile } from "node:child_process";

/**
 * Tailscale HTTPS 연결 (명세 17장 7 결정 2026-12-06: 개인 VPN은 Tailscale).
 * `tailscale serve`가 tailnet 안에서만 https://<기기>.ts.net 을 열고 이 PC의 127.0.0.1:<포트>로 넘긴다.
 * 서버 자체는 127.0.0.1에만 열려 있어도 되고, 공용 인터넷(`tailscale funnel`)에는 열지 않는다.
 * 넘겨받은 요청은 Host가 *.ts.net이고 X-Forwarded-For가 붙어 PC 밖 요청으로 다뤄진다(기기 토큰 필요).
 */

export type Exec = (args: string[]) => Promise<string>;

export interface TailscaleStatus {
  /** tailscale CLI가 있고 로그인돼 있는지 */
  available: boolean;
  /** 443이 이 앱으로 넘어오고 있는지 */
  serving: boolean;
  /** 443을 다른 용도로 쓰고 있어 건드리지 않는지 */
  conflict: boolean;
  /** 폰에서 열 HTTPS 주소 */
  url: string | null;
  error: string | null;
}

const HTTPS_PORT = "443";

export function makeTailscaleExec(bin = process.env.INGESTUDY_TAILSCALE_BIN ?? "tailscale"): Exec {
  return (args) => new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: 20_000, windowsHide: true }, (error, stdout, stderr) => {
      if (error) reject(new Error((stderr || stdout || error.message).toString().trim().split("\n").slice(0, 3).join(" ")));
      else resolve(stdout.toString());
    });
  });
}

interface ServeConfig {
  TCP?: Record<string, { HTTPS?: boolean; TCPForward?: string }>;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
}

/** serve 설정에서 443의 상태를 읽는다. */
export function readServe(config: ServeConfig, host: string, port: number): { serving: boolean; conflict: boolean } {
  const tcp = config.TCP?.[HTTPS_PORT];
  if (!tcp) return { serving: false, conflict: false };
  if (!tcp.HTTPS) return { serving: false, conflict: true };
  const handlers = config.Web?.[`${host}:${HTTPS_PORT}`]?.Handlers ?? {};
  const paths = Object.keys(handlers);
  const ours = paths.length === 1 && paths[0] === "/" && /^http:\/\/(127\.0\.0\.1|localhost):(\d+)\/?$/.exec(handlers["/"]?.Proxy ?? "")?.[2] === String(port);
  return { serving: ours, conflict: !ours };
}

export class TailscaleServe {
  private cache: { at: number; value: TailscaleStatus } | null = null;
  private busy: Promise<TailscaleStatus> | null = null;

  constructor(private readonly port: number, private readonly exec: Exec = makeTailscaleExec(), private readonly now: () => number = Date.now) {}

  /** 기기 화면이 3초마다 읽으므로 10초 동안은 지난 결과를 쓴다. */
  async status(fresh = false): Promise<TailscaleStatus> {
    if (!fresh && this.cache && this.now() - this.cache.at < 10_000) return this.cache.value;
    if (this.busy) return this.busy;
    this.busy = this.read().finally(() => { this.busy = null; });
    const value = await this.busy;
    this.cache = { at: this.now(), value };
    return value;
  }

  private async read(): Promise<TailscaleStatus> {
    const empty: TailscaleStatus = { available: false, serving: false, conflict: false, url: null, error: null };
    let host: string;
    try {
      const self = JSON.parse(await this.exec(["status", "--json"])) as { BackendState?: string; Self?: { DNSName?: string } };
      host = (self.Self?.DNSName ?? "").replace(/\.$/, "");
      if (self.BackendState !== "Running" || !host) return { ...empty, error: "Tailscale이 꺼져 있거나 로그인되지 않았어요." };
    } catch { return { ...empty, error: "Tailscale이 설치되지 않았거나 실행 중이 아니에요." }; }
    try {
      const raw = (await this.exec(["serve", "status", "--json"])).trim();
      const state = readServe(raw ? JSON.parse(raw) as ServeConfig : {}, host, this.port);
      return { available: true, ...state, url: state.serving ? `https://${host}/study` : null, error: null };
    } catch (error) {
      return { ...empty, available: true, error: error instanceof Error ? error.message : "serve 상태를 읽지 못했어요." };
    }
  }

  /** 켜기/끄기. 443을 다른 용도로 쓰고 있으면 건드리지 않는다. */
  async setEnabled(enabled: boolean): Promise<TailscaleStatus> {
    const current = await this.status(true);
    if (!current.available || current.conflict || current.serving === enabled) return current;
    try {
      await this.exec(enabled ? ["serve", "--bg", `--https=${HTTPS_PORT}`, `http://127.0.0.1:${this.port}`] : ["serve", `--https=${HTTPS_PORT}`, "off"]);
    } catch (error) {
      const next = await this.status(true);
      return { ...next, error: error instanceof Error ? error.message : "Tailscale 설정을 바꾸지 못했어요." };
    }
    return this.status(true);
  }
}
