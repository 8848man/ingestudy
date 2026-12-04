import { promises as fs } from "node:fs";
import http from "node:http";
import path from "node:path";
import type { Store } from "../core/db/store.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
};

export interface ServerDeps {
  store: Store;
  /** 빌드된 웹 화면 폴더 (없으면 API만) */
  webDir: string | null;
  vaultConfigured: boolean;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

export function createServer(deps: ServerDeps): http.Server {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method !== "GET") return sendJson(res, 405, { error: "method_not_allowed" });

    if (url.pathname === "/api/health") {
      return sendJson(res, 200, { ok: true, vaultConfigured: deps.vaultConfigured });
    }
    if (url.pathname === "/api/incidents") {
      const rows = deps.store.activeIncidents().map((r) => ({
        id: r.id,
        kind: r.kind,
        projectSlug: r.project_slug,
        month: r.month,
        occurredOn: r.occurred_on,
        issueId: r.issue_id,
        quote: r.quote,
        links: JSON.parse(r.links_json),
        sourcePath: r.source_path,
        category: r.category,
      }));
      return sendJson(res, 200, { incidents: rows });
    }
    if (url.pathname.startsWith("/api/")) return sendJson(res, 404, { error: "not_found" });

    if (!deps.webDir) return sendJson(res, 404, { error: "web_not_built" });
    const rel = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
    const abs = path.resolve(deps.webDir, "." + rel);
    if (!abs.startsWith(path.resolve(deps.webDir) + path.sep)) return sendJson(res, 403, { error: "forbidden" });
    try {
      const body = await fs.readFile(abs);
      res.writeHead(200, { "content-type": MIME[path.extname(abs)] ?? "application/octet-stream" });
      res.end(body);
    } catch {
      const index = await fs.readFile(path.join(deps.webDir, "index.html")).catch(() => null);
      if (!index) return sendJson(res, 404, { error: "not_found" });
      res.writeHead(200, { "content-type": MIME[".html"]! });
      res.end(index);
    }
  });
}
