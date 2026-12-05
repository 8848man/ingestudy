import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { Store } from "../src/core/db/store.js";
import { Devices } from "../src/core/devices.js";
import { createServer } from "../src/server/app.js";
import { type Exec, TailscaleServe, readServe } from "../src/server/tailscale.js";

const HOST = "pc.example-tailnet.ts.net";
const running = JSON.stringify({ BackendState: "Running", Self: { DNSName: `${HOST}.` } });
const ours = (port: number) => JSON.stringify({ TCP: { "443": { HTTPS: true } }, Web: { [`${HOST}:443`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } } } } });

/** 합성 tailscale CLI: 받은 명령을 기록하고 정해 둔 출력을 돌려준다. */
function fakeTailscale(state: { backend?: string; serve: string }): { exec: Exec; calls: string[][] } {
  const calls: string[][] = [];
  const exec: Exec = async (args) => {
    calls.push(args);
    if (args[0] === "status") {
      if (state.backend === "missing") throw new Error("not found");
      return state.backend ? JSON.stringify({ BackendState: state.backend, Self: { DNSName: `${HOST}.` } }) : running;
    }
    if (args.join(" ") === "serve status --json") return state.serve;
    if (args.includes("--bg")) { state.serve = ours(4317); return ""; }
    if (args.at(-1) === "off") { state.serve = "{}"; return ""; }
    throw new Error(`unexpected ${args.join(" ")}`);
  };
  return { exec, calls };
}

describe("Tailscale HTTPS", () => {
  it("443 설정을 이 앱 연결·다른 용도·없음으로 구분한다", () => {
    expect(readServe({}, HOST, 4317)).toEqual({ serving: false, conflict: false });
    expect(readServe(JSON.parse(ours(4317)), HOST, 4317)).toEqual({ serving: true, conflict: false });
    expect(readServe(JSON.parse(ours(9999)), HOST, 4317)).toEqual({ serving: false, conflict: true });
    expect(readServe({ TCP: { "443": { TCPForward: "127.0.0.1:22" } } }, HOST, 4317)).toEqual({ serving: false, conflict: true });
  });

  it("켜고 끄면 serve 명령을 부르고 HTTPS 주소를 알려 준다", async () => {
    const { exec, calls } = fakeTailscale({ serve: "" });
    const serve = new TailscaleServe(4317, exec);
    expect(await serve.status()).toMatchObject({ available: true, serving: false, url: null });
    expect(await serve.setEnabled(true)).toMatchObject({ serving: true, url: `https://${HOST}/study` });
    expect(calls).toContainEqual(["serve", "--bg", "--https=443", "http://127.0.0.1:4317"]);
    expect(calls.some((args) => args.includes("funnel"))).toBe(false);
    expect(await serve.setEnabled(false)).toMatchObject({ serving: false, url: null });
    expect(calls).toContainEqual(["serve", "--https=443", "off"]);
  });

  it("443을 다른 용도로 쓰거나 Tailscale이 없으면 설정을 바꾸지 않는다", async () => {
    const other = fakeTailscale({ serve: ours(9999) });
    expect(await new TailscaleServe(4317, other.exec).setEnabled(true)).toMatchObject({ conflict: true, serving: false });
    expect(other.calls.some((args) => args.includes("--bg"))).toBe(false);

    const missing = fakeTailscale({ backend: "missing", serve: "" });
    expect(await new TailscaleServe(4317, missing.exec).setEnabled(true)).toMatchObject({ available: false });
    const stopped = fakeTailscale({ backend: "Stopped", serve: "" });
    expect(await new TailscaleServe(4317, stopped.exec).status()).toMatchObject({ available: false });
    expect([...missing.calls, ...stopped.calls].some((args) => args.includes("--bg"))).toBe(false);
  });

  it("프록시를 거친 요청은 루프백으로 들어와도 PC 밖 요청으로 다룬다", async () => {
    const store = new Store();
    const server = createServer({ store, webDir: null, vaultConfigured: true, devices: new Devices(store.db) });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const get = (path: string, headers: Record<string, string>) => new Promise<number>((resolve, reject) => {
      http.get({ host: "127.0.0.1", port, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); }).on("error", reject);
    });
    try {
      expect(await get("/api/cards", {})).toBe(200);
      expect(await get("/api/cards", { "x-forwarded-for": "100.64.0.9" })).toBe(401);
      expect(await get("/api/cards", { "x-forwarded-host": HOST })).toBe(401);
      expect(await get("/api/cards", { forwarded: "for=100.64.0.9" })).toBe(401);
      expect(await get("/api/devices", { "x-forwarded-for": "100.64.0.9" })).toBe(401);
    } finally { server.close(); store.close(); }
  });
});
