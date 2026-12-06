import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { localPcUrl } from "../src/web/api.js";

describe("PC 화면 127.0.0.1 안내 주소 (ISSUE-031)", () => {
  it("같은 네트워크 http 주소면 같은 포트의 127.0.0.1 주소를 만든다", () => {
    expect(localPcUrl({ protocol: "http:", port: "4317", pathname: "/ingest", hash: "#devices" })).toBe("http://127.0.0.1:4317/ingest#devices");
  });

  it("HTTPS 프록시 주소처럼 서버 포트를 모르면 null", () => {
    expect(localPcUrl({ protocol: "https:", port: "", pathname: "/ingest", hash: "" })).toBeNull();
    expect(localPcUrl({ protocol: "http:", port: "", pathname: "/ingest", hash: "" })).toBeNull();
  });
});

/** sw.js를 가짜 self·caches·fetch로 돌려 이동(navigate) 응답을 어느 키로 저장하는지 본다. */
function loadServiceWorker() {
  const listeners: Record<string, (event: unknown) => void> = {};
  const puts: string[] = [];
  const cache = { put: async (key: unknown) => { puts.push(String(key)); }, addAll: async () => {} };
  const context = {
    self: { location: { origin: "http://pc.test" }, addEventListener: (type: string, fn: (event: unknown) => void) => { listeners[type] = fn; },
      skipWaiting: async () => {}, clients: { claim: async () => {} } },
    caches: { open: async () => cache, match: async () => undefined, keys: async () => [], delete: async () => true },
    fetch: async () => ({ ok: true, redirected: false, clone() { return this; } }),
    URL, Response: { error: () => ({ error: true }) }, Promise,
  };
  vm.runInNewContext(readFileSync(new URL("../src/web/public/sw.js", import.meta.url), "utf8"), context);
  const navigate = async (path: string) => {
    let pending: Promise<unknown> = Promise.resolve();
    listeners.fetch!({ request: { method: "GET", mode: "navigate", url: `http://pc.test${path}` }, respondWith: (p: Promise<unknown>) => { pending = p; } });
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { navigate, puts };
}

describe("서비스 워커 화면 저장 (ISSUE-032)", () => {
  it("/study 이동만 /study 키로 저장한다", async () => {
    const sw = loadServiceWorker();
    await sw.navigate("/study");
    expect(sw.puts).toEqual(["/study"]);
  });

  it("/ingest 등 다른 이동은 /study 저장본을 덮지 않는다", async () => {
    const sw = loadServiceWorker();
    await sw.navigate("/ingest");
    await sw.navigate("/");
    await sw.navigate("/ingest#devices");
    expect(sw.puts).toEqual([]);
  });
});
