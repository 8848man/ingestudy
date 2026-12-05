import { useEffect, useState } from "react";

import { apiFetch } from "./api.js";

export type Connection = "checking" | "online" | "offline";

/** PC 서버 연결 상태를 주기적으로 확인한다(docs/ux-flow.md 1.1). */
export function useHealth(intervalMs = 15_000): { connection: Connection; vaultConfigured: boolean | null } {
  const [connection, setConnection] = useState<Connection>("checking");
  const [vaultConfigured, setVaultConfigured] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    const check = () => apiFetch("/api/health").then((r) => r.ok ? r.json() : Promise.reject(new Error("bad")))
      .then((body: { vaultConfigured?: boolean }) => {
        if (!alive) return;
        setConnection("online");
        setVaultConfigured(Boolean(body.vaultConfigured));
      })
      .catch(() => { if (alive) setConnection("offline"); });
    void check();
    const timer = setInterval(check, intervalMs);
    return () => { alive = false; clearInterval(timer); };
  }, [intervalMs]);
  return { connection, vaultConfigured };
}
