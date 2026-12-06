import { useEffect, useState } from "react";

import { apiFetch } from "./api.js";

/** unauthorized: 서버는 켜져 있지만 이 주소·기기로는 API를 쓸 수 없음(401, ISSUE-031). */
export type Connection = "checking" | "online" | "offline" | "unauthorized";

/** PC 서버 연결 상태를 주기적으로 확인한다(docs/ux-flow.md 1.1). */
export function useHealth(intervalMs = 15_000): { connection: Connection; vaultConfigured: boolean | null } {
  const [connection, setConnection] = useState<Connection>("checking");
  const [vaultConfigured, setVaultConfigured] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    const check = () => apiFetch("/api/health").then((r) => {
      if (r.status === 401) { if (alive) setConnection("unauthorized"); return null; }
      return r.ok ? r.json() as Promise<{ vaultConfigured?: boolean }> : Promise.reject(new Error("bad"));
    })
      .then((body) => {
        if (!alive || !body) return;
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
