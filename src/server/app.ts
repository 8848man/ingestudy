import { promises as fs } from "node:fs";
import http from "node:http";
import path from "node:path";
import type { Store } from "../core/db/store.js";
import type { LearningWorker } from "../core/ai/worker.js";
import { evaluateAnswer, generateFollowUp, reviewAppeal } from "../core/ai/cards.js";
import { probeCli } from "../core/ai/runner.js";
import type { Settings } from "../core/config.js";
import { checkVault, commonVaultPaths, obsidianVaultPaths } from "../core/vault/discovery.js";
import type { Preparation } from "../core/prepare.js";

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
  worker?: LearningWorker;
  getSettings?: () => Settings;
  updateSettings?: (input: unknown) => Settings;
  getWorker?: () => LearningWorker;
  preparation?: Preparation;
}

function localSettingsRequest(req: http.IncomingMessage): boolean {
  const address = req.socket.remoteAddress;
  const host = req.headers.host ?? "";
  const origin = req.headers.origin;
  return (address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1")
    && /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)
    && (!origin || origin === `http://${host}`);
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  let body = "";
  for await (const chunk of req) {
    body += chunk.toString();
    if (body.length > 10_000) throw new Error("too_large");
  }
  const value: unknown = JSON.parse(body);
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("invalid_json");
  return value as Record<string, unknown>;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

export function createServer(deps: ServerDeps): http.Server {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/api/settings" && req.method === "PUT") {
      if (!localSettingsRequest(req)) return sendJson(res, 403, { error: "local_only" });
      if (!deps.updateSettings) return sendJson(res, 404, { error: "not_found" });
      try { return sendJson(res, 200, { settings: deps.updateSettings(await readJson(req)) }); }
      catch (error) { return sendJson(res, 400, { error: error instanceof Error ? error.message : "invalid_settings" }); }
    }
    if (url.pathname === "/api/settings/check" && req.method === "POST") {
      if (!localSettingsRequest(req)) return sendJson(res, 403, { error: "local_only" });
      if (!deps.getSettings) return sendJson(res, 404, { error: "not_found" });
      const settings = deps.getSettings();
      try { return sendJson(res, 200, { tool: settings.aiTool, ...await probeCli(settings.aiTool, settings.aiBinPath) }); }
      catch (error) { return sendJson(res, 200, { tool: settings.aiTool, error: error instanceof Error ? error.message : "도구 확인 실패" }); }
    }
    if (url.pathname === "/api/vault/check" && req.method === "POST") {
      if (!localSettingsRequest(req)) return sendJson(res, 403, { error: "local_only" });
      try {
        const body = await readJson(req);
        if (typeof body.path !== "string" || !path.isAbsolute(body.path)) return sendJson(res, 400, { error: "invalid_path" });
        return sendJson(res, 200, await checkVault(body.path));
      } catch { return sendJson(res, 400, { error: "invalid_json" }); }
    }
    if (url.pathname === "/api/prepare" && req.method === "POST") {
      if (!localSettingsRequest(req)) return sendJson(res, 403, { error: "local_only" });
      if (!deps.preparation) return sendJson(res, 404, { error: "not_found" });
      try { return deps.preparation.start() ? sendJson(res, 202, deps.preparation.snapshot()) : sendJson(res, 409, { error: "already_running" }); }
      catch (error) { return sendJson(res, 400, { error: error instanceof Error ? error.message : "prepare_failed" }); }
    }
    if (url.pathname === "/api/prepare/stop" && req.method === "POST") {
      if (!localSettingsRequest(req)) return sendJson(res, 403, { error: "local_only" });
      if (!deps.preparation) return sendJson(res, 404, { error: "not_found" });
      deps.preparation.stop();
      return sendJson(res, 202, deps.preparation.snapshot());
    }
    if (req.method === "POST" && url.pathname === "/api/answers") {
      try {
        const body = await readJson(req);
        if (typeof body.cardId !== "string" || typeof body.answer !== "string" || !body.answer.trim() || body.answer.length > 4000 || !deps.store.activeCards().some((card) => card.id === body.cardId)) {
          return sendJson(res, 400, { error: "invalid_answer" });
        }
        const id = deps.store.saveAnswer(body.cardId, body.answer.trim(), new Date().toISOString());
        const worker = deps.getWorker?.() ?? deps.worker;
        if (worker) void evaluateAnswer(deps.store, worker, id);
        return sendJson(res, 202, { id });
      } catch { return sendJson(res, 400, { error: "invalid_json" }); }
    }
    if (req.method === "POST" && /^\/api\/answers\/\d+\/feedback$/.test(url.pathname)) {
      try {
        const id = Number(url.pathname.split("/")[3]);
        const body = await readJson(req);
        const validReasons = ["주제가 안 맞음", "설명이 별로"];
        if (!deps.store.getAnswer(id) || !["어려움", "딱 좋음", "쉬움", "이미 앎", "도움 안 됨"].includes(body.feedback as string)
          || (body.note !== undefined && (typeof body.note !== "string" || body.note.length > 1000))
          || (body.feedback === "도움 안 됨" && !validReasons.includes(body.reason as string))
          || (body.reason !== undefined && (body.feedback !== "도움 안 됨" || !validReasons.includes(body.reason as string)))) {
          return sendJson(res, 400, { error: "invalid_feedback" });
        }
        const followUp = body.feedback !== "딱 좋음";
        if (!deps.store.createFeedback(id, body.feedback as string, typeof body.note === "string" ? body.note : null, followUp,
          typeof body.reason === "string" ? body.reason : null)) return sendJson(res, 409, { error: "feedback_exists" });
        if (!followUp) deps.store.completeQueueCard(deps.store.getAnswer(id)!.card_id);
        const worker = deps.getWorker?.() ?? deps.worker;
        if (followUp && worker) void generateFollowUp(deps.store, worker, id);
        else if (followUp) deps.store.finishFollowUp(id, "deferred", null, "학습 작업자가 설정되지 않았습니다.");
        return sendJson(res, 200, { ok: true });
      } catch { return sendJson(res, 400, { error: "invalid_json" }); }
    }
    if (req.method === "POST" && /^\/api\/answers\/\d+\/appeal$/.test(url.pathname)) {
      try {
        const id = Number(url.pathname.split("/")[3]);
        const body = await readJson(req);
        const answer = deps.store.getAnswer(id);
        if (!answer || answer.evaluation_status !== "done" || typeof body.reason !== "string" || !body.reason.trim() || body.reason.length > 1000) {
          return sendJson(res, 400, { error: "invalid_appeal" });
        }
        if (!deps.store.createAppeal(id, body.reason.trim())) return sendJson(res, 409, { error: "appeal_exists" });
        const worker = deps.getWorker?.() ?? deps.worker;
        if (worker) void reviewAppeal(deps.store, worker, id);
        else deps.store.finishAppeal(id, "deferred", null);
        return sendJson(res, 202, { ok: true });
      } catch { return sendJson(res, 400, { error: "invalid_json" }); }
    }
    if (req.method !== "GET") return sendJson(res, 405, { error: "method_not_allowed" });

    if (url.pathname === "/api/health") {
      return sendJson(res, 200, { ok: true, vaultConfigured: deps.getSettings ? deps.getSettings().vaultPath !== null : deps.vaultConfigured });
    }
    if (url.pathname === "/api/settings" && deps.getSettings) return sendJson(res, 200, { settings: deps.getSettings() });
    if (url.pathname === "/api/vault/candidates") {
      if (!localSettingsRequest(req)) return sendJson(res, 403, { error: "local_only" });
      const paths = await commonVaultPaths();
      if (deps.getSettings?.().obsidianDiscoveryAllowed) paths.push(...await obsidianVaultPaths());
      return sendJson(res, 200, { candidates: [...new Set(paths)] });
    }
    if (url.pathname === "/api/prepare" && deps.preparation) return sendJson(res, 200, deps.preparation.snapshot());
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
    if (url.pathname === "/api/cards") {
      const cards = deps.store.activeCards().map((r) => ({ id: r.id, title: r.title, reason: r.reason, explanation: r.explanation,
        example: r.example, question: r.question, rubric: JSON.parse(r.rubric_json), modelAnswer: r.model_answer, sourcePath: r.source_path }));
      return sendJson(res, 200, { cards });
    }
    if (/^\/api\/answers\/\d+$/.test(url.pathname)) {
      const id = Number(url.pathname.split("/")[3]);
      const answer = deps.store.getAnswer(id);
      const appeal = deps.store.getAppeal(id);
      return answer ? sendJson(res, 200, { answer: { id: answer.id, evaluationStatus: answer.evaluation_status,
        evaluation: answer.evaluation_json ? JSON.parse(answer.evaluation_json) : null, feedback: answer.feedback,
        followUp: deps.store.getFollowUp(id), appeal: appeal ? { reason: appeal.reason, status: appeal.status,
          evaluation: appeal.evaluation_json ? JSON.parse(appeal.evaluation_json) : null } : null } }) : sendJson(res, 404, { error: "not_found" });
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
