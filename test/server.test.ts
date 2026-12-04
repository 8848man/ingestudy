import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { Store } from "../src/core/db/store.js";
import { ingestIncidents } from "../src/core/pipeline.js";
import { FsVaultReader } from "../src/core/vault/reader.js";
import { createServer } from "../src/server/app.js";
import { copyFixtureVault } from "./helpers.js";

describe("HTTP API", () => {
  let cleanup = () => {};
  afterEach(() => cleanup());

  it("/api/health와 /api/incidents를 돌려준다", async () => {
    const v = copyFixtureVault();
    const store = new Store();
    await ingestIncidents(new FsVaultReader(v.root), store, "t1");
    const server = createServer({ store, webDir: null, vaultConfigured: true });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    cleanup = () => {
      server.close();
      v.cleanup();
    };
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const health = await (await fetch(`${base}/api/health`)).json();
    expect(health).toEqual({ ok: true, vaultConfigured: true });

    const body = (await (await fetch(`${base}/api/incidents`)).json()) as { incidents: Array<{ projectSlug: string }> };
    expect(body.incidents).toHaveLength(10);

    expect((await fetch(`${base}/api/incidents`, { method: "POST" })).status).toBe(405);
  });
});
