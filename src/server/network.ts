import type http from "node:http";
import os from "node:os";

/**
 * 서버가 어디에 열릴지 정한다(명세 14장 네트워크 단계 중 "같은 공유기 안 접속").
 * 기본은 이 PC(127.0.0.1)만. 사용자가 PC 화면에서 켜면 같은 네트워크(0.0.0.0)에도 연다.
 * 공용 인터넷 공개(포트 포워딩 등)는 하지 않는다. 집 밖 접속은 2단계 개인 VPN이다.
 */

export interface NetworkStatus {
  /** 사용자가 고른 값 */
  enabled: boolean;
  /** 실제로 같은 네트워크에 열려 있는지 */
  listening: boolean;
  /** 폰에서 열 주소 후보 */
  addresses: string[];
  error: string | null;
}

export interface NetworkAccess {
  status(): NetworkStatus;
  setEnabled(enabled: boolean): void;
}

const VIRTUAL_ADAPTER = /vEthernet|WSL|Hyper-V|docker|VirtualBox|VMware|vboxnet|veth|br-/i;

/** 폰이 붙을 가능성이 높은 순서: 집 공유기(192.168) → 10.x → 172.16~31 → 개인 VPN(100.64~127). 가상 어댑터는 뒤로. */
function rank(name: string, address: string): number {
  const base = address.startsWith("192.168.") ? 0 : address.startsWith("10.") ? 1 : address.startsWith("172.") ? 2 : 3;
  return (VIRTUAL_ADAPTER.test(name) ? 10 : 0) + base;
}

/** 사설 IPv4 주소만 고른다(공용 주소를 안내하지 않는다). */
export function privateAddresses(interfaces = os.networkInterfaces()): string[] {
  const result: Array<{ address: string; rank: number }> = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const item of list ?? []) {
      if (item.family !== "IPv4" || item.internal) continue;
      if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(item.address)) result.push({ address: item.address, rank: rank(name, item.address) });
    }
  }
  return result.sort((a, b) => a.rank - b.rank).map((item) => item.address);
}

export class ServerListener implements NetworkAccess {
  private enabled: boolean;
  private listening = false;
  private error: string | null = null;
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly server: http.Server, private readonly port: number, initial: boolean,
    private readonly onChange: (enabled: boolean) => void = () => {}, private readonly log: (line: string) => void = console.log) {
    this.enabled = initial;
  }

  start(): Promise<void> {
    return this.apply(this.enabled);
  }

  status(): NetworkStatus {
    return { enabled: this.enabled, listening: this.listening,
      addresses: this.listening ? privateAddresses().map((ip) => `http://${ip}:${this.port}/study`) : [], error: this.error };
  }

  setEnabled(enabled: boolean): void {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    this.onChange(enabled);
    // 지금 처리 중인 응답을 먼저 보내고 다시 연다.
    setTimeout(() => { void this.apply(enabled); }, 200);
  }

  private apply(lan: boolean): Promise<void> {
    this.chain = this.chain.then(async () => {
      if (this.server.listening) {
        await new Promise<void>((resolve) => { this.server.close(() => resolve()); this.server.closeAllConnections(); });
      }
      try {
        await this.listen(lan ? "0.0.0.0" : "127.0.0.1");
        this.listening = lan;
        this.error = null;
      } catch (error) {
        this.listening = false;
        this.error = error instanceof Error ? error.message : String(error);
        // 같은 네트워크로 열기에 실패하면 이 PC 전용으로 되돌린다.
        if (lan) await this.listen("127.0.0.1").catch(() => {});
      }
      this.log(`Ingestudy: http://127.0.0.1:${this.port}${this.listening ? ` · 같은 네트워크: ${this.status().addresses.join(", ")}` : ""}`);
    });
    return this.chain;
  }

  private listen(host: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const onError = (error: Error) => { this.server.off("listening", onListening); reject(error); };
      const onListening = () => { this.server.off("error", onError); resolve(); };
      this.server.once("error", onError);
      this.server.once("listening", onListening);
      this.server.listen(this.port, host);
    });
  }
}
