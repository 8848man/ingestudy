import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/core/config.js";
import { CODE_MAX_FAILURES, CODE_TTL_MS, Devices, MAX_PENDING } from "../src/core/devices.js";
import { Store } from "../src/core/db/store.js";
import { createServer } from "../src/server/app.js";
import { ServerListener, privateAddresses } from "../src/server/network.js";

describe("기기 페어링", () => {
  it("코드로 요청 → 승인 대기 → 승인 → 해제 순서로 바뀐다", () => {
    const store = new Store();
    const devices = new Devices(store.db);
    const { code } = devices.issueCode();
    expect(code).toMatch(/^\d{6}$/);
    const result = devices.pair(code, "  테스트 폰 ");
    if (!result.ok) throw new Error(result.error);
    expect(result.device).toMatchObject({ name: "테스트 폰", status: "pending" });
    // 코드는 한 번만 쓴다.
    expect(devices.currentCode()).toBeNull();
    expect(devices.pair(code, "다른 폰")).toEqual({ ok: false, error: "invalid_code" });
    // 토큰 원문은 저장하지 않는다.
    expect(JSON.stringify(store.db.prepare("SELECT * FROM device").all())).not.toContain(result.token);

    expect(devices.authenticate(result.token)?.status).toBe("pending");
    expect(devices.approve(result.device.id)).toBe(true);
    expect(devices.approve(result.device.id)).toBe(false);
    const seen = devices.authenticate(result.token);
    expect(seen?.status).toBe("approved");
    expect(seen?.lastSeenAt).not.toBeNull();
    expect(devices.revoke(result.device.id)).toBe(true);
    expect(devices.authenticate(result.token)?.status).toBe("revoked");
    expect(devices.list()).toHaveLength(0);
    expect(devices.authenticate("x".repeat(43))).toBeNull();
    store.close();
  });

  it("틀린 코드를 여러 번 넣으면 코드를 버리고, 만료된 코드는 받지 않는다", () => {
    const store = new Store();
    let now = new Date("2026-12-06T09:00:00Z");
    const devices = new Devices(store.db, () => now);
    const { code } = devices.issueCode();
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < CODE_MAX_FAILURES; i++) expect(devices.pair(wrong, "폰").ok).toBe(false);
    expect(devices.currentCode()).toBeNull();
    expect(devices.pair(code, "폰").ok).toBe(false);

    const second = devices.issueCode().code;
    now = new Date(now.getTime() + CODE_TTL_MS);
    expect(devices.currentCode()).toBeNull();
    expect(devices.pair(second, "폰").ok).toBe(false);
    store.close();
  });

  it("이름이 없거나 승인 대기 기기가 너무 많으면 받지 않는다", () => {
    const store = new Store();
    const devices = new Devices(store.db);
    expect(devices.pair(devices.issueCode().code, " ")).toEqual({ ok: false, error: "invalid_name" });
    for (let i = 0; i < MAX_PENDING; i++) expect(devices.pair(devices.issueCode().code, `폰 ${i}`).ok).toBe(true);
    expect(devices.pair(devices.issueCode().code, "하나 더")).toEqual({ ok: false, error: "too_many_pending" });
    store.close();
  });
});

/** 같은 네트워크의 폰처럼 보이게 Host를 사설 주소로 바꿔 보낸다. */
function phoneRequest(port: number, method: string, path: string, token?: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({ host: "127.0.0.1", port, method, path, headers: {
      host: `192.168.0.10:${port}`,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}),
    } }, (res) => {
      let text = "";
      res.on("data", (chunk: Buffer) => { text += chunk.toString(); });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) as Record<string, unknown> : {} }));
    });
    req.on("error", reject);
    req.end(payload);
  });
}

describe("폰 접근 제어 API", () => {
  let cleanup = () => {};
  afterEach(() => cleanup());

  it("PC 밖 요청은 승인된 기기 토큰이 있어야 데이터를 받고, 기기 관리는 PC에서만 한다", async () => {
    const store = new Store();
    const devices = new Devices(store.db);
    const settings = { ...loadConfig({ INGESTUDY_DATA_DIR: "unused-test-dir" }), vaultPath: "/vault/secret-path" };
    const server = createServer({ store, webDir: null, vaultConfigured: true, devices, getSettings: () => settings });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    cleanup = () => { server.close(); store.close(); };
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    expect((await phoneRequest(port, "GET", "/api/cards")).status).toBe(401);
    expect((await phoneRequest(port, "GET", "/api/health")).status).toBe(401);
    expect((await phoneRequest(port, "GET", "/api/devices")).status).toBe(401);
    expect((await phoneRequest(port, "GET", "/api/devices/me")).body).toEqual({ local: false, status: "unpaired" });
    expect((await phoneRequest(port, "POST", "/api/pair", undefined, { code: "123456", name: "폰" })).status).toBe(400);

    // PC에서 코드를 만들고 폰이 요청한다.
    const issued = await (await fetch(`${base}/api/devices/code`, { method: "POST" })).json() as { code: { code: string } };
    const paired = await phoneRequest(port, "POST", "/api/pair", undefined, { code: issued.code.code, name: "테스트 폰" });
    expect(paired.status).toBe(201);
    const token = paired.body.token as string;
    const deviceId = (paired.body.device as { id: number }).id;
    expect((await phoneRequest(port, "GET", "/api/devices/me", token)).body).toMatchObject({ status: "pending" });
    expect((await phoneRequest(port, "GET", "/api/cards", token))).toMatchObject({ status: 401, body: { error: "pending" } });

    const list = await (await fetch(`${base}/api/devices`)).json() as { devices: Array<{ id: number; status: string }>; code: unknown };
    expect(list.devices).toEqual([expect.objectContaining({ id: deviceId, status: "pending" })]);
    expect(list.code).toBeNull();
    expect((await fetch(`${base}/api/devices/${deviceId}/approve`, { method: "POST" })).status).toBe(200);

    expect((await phoneRequest(port, "GET", "/api/cards", token)).status).toBe(200);
    // 폰에는 PC의 볼트 경로를 보내지 않는다.
    const phoneSettings = (await phoneRequest(port, "GET", "/api/settings", token)).body.settings as Record<string, unknown>;
    expect(phoneSettings).toMatchObject({ vaultConnected: true });
    expect(JSON.stringify(phoneSettings)).not.toContain("secret-path");
    // 승인된 폰도 기기 관리와 PC 전용 API는 못 쓴다.
    expect((await phoneRequest(port, "GET", "/api/devices", token)).status).toBe(403);
    expect((await phoneRequest(port, "POST", `/api/devices/${deviceId}/revoke`, token)).status).toBe(403);
    expect((await phoneRequest(port, "POST", "/api/prepare", token)).status).toBe(403);

    expect((await fetch(`${base}/api/devices/${deviceId}/revoke`, { method: "POST" })).status).toBe(200);
    expect((await phoneRequest(port, "GET", "/api/cards", token))).toMatchObject({ status: 401, body: { error: "revoked" } });
    expect((await fetch(`${base}/api/devices/me`)).status).toBe(200);
  });
});

describe("같은 네트워크 열기", () => {
  it("사설 IPv4 주소만 폰 주소 후보로 고른다", () => {
    const base = { netmask: "", mac: "", cidr: null } as const;
    expect(privateAddresses({
      lo: [{ ...base, address: "127.0.0.1", family: "IPv4", internal: true }],
      "vEthernet (WSL)": [{ ...base, address: "172.26.128.1", family: "IPv4", internal: false }],
      Tailscale: [{ ...base, address: "100.101.2.3", family: "IPv4", internal: false }],
      wifi: [{ ...base, address: "192.168.0.12", family: "IPv4", internal: false }, { ...base, address: "fe80::1", family: "IPv6", internal: false, scopeid: 1 }],
      office: [{ ...base, address: "172.20.1.5", family: "IPv4", internal: false }],
      wan: [{ ...base, address: "8.8.4.4", family: "IPv4", internal: false }],
    })).toEqual(["192.168.0.12", "172.20.1.5", "100.101.2.3", "172.26.128.1"]);
  });

  it("켜면 모든 주소로, 끄면 이 PC로만 다시 연다", async () => {
    const port = await new Promise<number>((resolve) => {
      const probe = net.createServer().listen(0, "127.0.0.1", () => { const p = (probe.address() as AddressInfo).port; probe.close(() => resolve(p)); });
    });
    const server = http.createServer((_req, res) => res.end("ok"));
    const saved: boolean[] = [];
    const listener = new ServerListener(server, port, false, (enabled) => saved.push(enabled), () => {});
    try {
      await listener.start();
      expect((server.address() as AddressInfo).address).toBe("127.0.0.1");
      expect(listener.status()).toMatchObject({ enabled: false, listening: false, addresses: [] });

      listener.setEnabled(true);
      await expect.poll(() => listener.status().listening, { timeout: 3000 }).toBe(true);
      expect((server.address() as AddressInfo).address).toBe("0.0.0.0");
      expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("ok");

      listener.setEnabled(false);
      await expect.poll(() => (server.address() as AddressInfo | null)?.address, { timeout: 3000 }).toBe("127.0.0.1");
      expect(saved).toEqual([true, false]);
    } finally { server.close(); }
  });
});
