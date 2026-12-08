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
import type { Devices } from "../core/devices.js";
import type { NetworkAccess } from "./network.js";
import type { TailscaleStatus } from "./tailscale.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
};

/** 서비스 워커와 manifest는 늘 새로 받게 한다(옛 화면이 남지 않도록). */
const NO_CACHE = new Set(["/sw.js", "/manifest.webmanifest", "/index.html"]);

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
  /** 폰 페어링·기기 관리(명세 14장). 없으면 PC 밖 요청은 API를 쓸 수 없다. */
  devices?: Devices;
  /** 같은 네트워크 열기 켜기/끄기 */
  network?: NetworkAccess;
  /** Tailscale HTTPS 켜기/끄기 */
  tailscale?: { status(): Promise<TailscaleStatus>; setEnabled(enabled: boolean): Promise<TailscaleStatus> };
}

/**
 * 이 PC에서 온 요청인지: 루프백 주소로 들어왔고 Host도 루프백이어야 한다.
 * 프록시(`tailscale serve` 등)를 거친 요청은 루프백으로 들어와도 PC 밖 요청으로 본다.
 */
function isLocalRequest(req: http.IncomingMessage): boolean {
  const address = req.socket.remoteAddress;
  const host = req.headers.host ?? "";
  return (address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1")
    && /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)
    && !req.headers["x-forwarded-for"] && !req.headers["x-forwarded-host"] && !req.headers.forwarded;
}

function localSettingsRequest(req: http.IncomingMessage): boolean {
  const origin = req.headers.origin;
  return isLocalRequest(req) && (!origin || origin === `http://${req.headers.host ?? ""}`);
}

function bearerToken(req: http.IncomingMessage): string | null {
  const match = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(req.headers.authorization ?? "");
  return match ? match[1]! : null;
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
    const local = isLocalRequest(req);

    // 폰 연결 요청과 내 기기 상태는 페어링 전에도 받는다.
    if (url.pathname === "/api/pair" && req.method === "POST") {
      if (!deps.devices) return sendJson(res, 404, { error: "not_found" });
      try {
        const body = await readJson(req);
        const result = deps.devices.pair(body.code, body.name);
        return result.ok ? sendJson(res, 201, { token: result.token, device: result.device })
          : sendJson(res, result.error === "too_many_pending" ? 429 : 400, { error: result.error });
      } catch { return sendJson(res, 400, { error: "invalid_json" }); }
    }
    if (url.pathname === "/api/devices/me" && req.method === "GET") {
      if (local) return sendJson(res, 200, { local: true, status: "approved" });
      const device = deps.devices?.authenticate(bearerToken(req)) ?? null;
      return sendJson(res, 200, device ? { local: false, status: device.status, name: device.name } : { local: false, status: "unpaired" });
    }
    // PC 밖에서 온 API 요청은 승인된 기기 토큰이 있어야 한다. 화면 파일(정적 자원)은 데이터가 없어 그대로 준다.
    if (!local && url.pathname.startsWith("/api/")) {
      const device = deps.devices?.authenticate(bearerToken(req)) ?? null;
      if (!device || device.status !== "approved") return sendJson(res, 401, { error: device ? device.status : "unpaired" });
    }

    if (url.pathname.startsWith("/api/devices") && deps.devices) {
      if (!localSettingsRequest(req)) return sendJson(res, 403, { error: "local_only" });
      const devices = deps.devices;
      if (url.pathname === "/api/devices" && req.method === "GET") {
        return sendJson(res, 200, { network: deps.network?.status() ?? null, tailscale: deps.tailscale ? await deps.tailscale.status() : null,
          code: devices.currentCode(), devices: devices.list() });
      }
      if (url.pathname === "/api/devices/code" && req.method === "POST") return sendJson(res, 201, { code: devices.issueCode() });
      if (url.pathname === "/api/devices/code" && req.method === "DELETE") { devices.clearCode(); return sendJson(res, 200, { ok: true }); }
      if (url.pathname === "/api/devices/network" && req.method === "POST") {
        if (!deps.network) return sendJson(res, 404, { error: "not_found" });
        try {
          const body = await readJson(req);
          if (typeof body.enabled !== "boolean") return sendJson(res, 400, { error: "invalid_network" });
          deps.network.setEnabled(body.enabled);
          return sendJson(res, 202, { network: deps.network.status() });
        } catch { return sendJson(res, 400, { error: "invalid_json" }); }
      }
      if (url.pathname === "/api/devices/tailscale" && req.method === "POST") {
        if (!deps.tailscale) return sendJson(res, 404, { error: "not_found" });
        try {
          const body = await readJson(req);
          if (typeof body.enabled !== "boolean") return sendJson(res, 400, { error: "invalid_tailscale" });
          return sendJson(res, 200, { tailscale: await deps.tailscale.setEnabled(body.enabled) });
        } catch { return sendJson(res, 400, { error: "invalid_json" }); }
      }
      const action = /^\/api\/devices\/(\d+)\/(approve|revoke)$/.exec(url.pathname);
      if (action && req.method === "POST") {
        const id = Number(action[1]);
        const ok = action[2] === "approve" ? devices.approve(id) : devices.revoke(id);
        return ok ? sendJson(res, 200, { device: devices.get(id) }) : sendJson(res, 409, { error: "invalid_state" });
      }
      return sendJson(res, 404, { error: "not_found" });
    }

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
        // clientId: 폰이 오프라인에서 쓴 답(미전송 답변). 그사이 대기열이 바뀌었을 수 있어 카드가 있기만 하면 받고, 같은 id는 한 번만 저장한다.
        const clientId = body.clientId;
        if (clientId !== undefined && (typeof clientId !== "string" || !/^[A-Za-z0-9-]{8,64}$/.test(clientId))) return sendJson(res, 400, { error: "invalid_answer" });
        // 이미 받은 답이면 내용과 상관없이 처음 id를 돌려준다(응답만 놓쳐 다시 보낸 경우).
        const known = clientId === undefined ? undefined : deps.store.answerIdForClient(clientId);
        if (known !== undefined) return sendJson(res, 200, { id: known, duplicate: true });
        if (typeof body.cardId !== "string" || typeof body.answer !== "string" || !body.answer.trim() || body.answer.length > 4000
          || (clientId === undefined ? !deps.store.activeCards().some((card) => card.id === body.cardId) : !deps.store.getCard(body.cardId))) {
          return sendJson(res, 400, { error: "invalid_answer" });
        }
        const now = new Date().toISOString();
        const saved = clientId === undefined ? { id: deps.store.saveAnswer(body.cardId, body.answer.trim(), now), created: true }
          : deps.store.saveClientAnswer(clientId, body.cardId, body.answer.trim(), now);
        if (!saved.created) return sendJson(res, 200, { id: saved.id, duplicate: true });
        const worker = deps.getWorker?.() ?? deps.worker;
        if (worker) void evaluateAnswer(deps.store, worker, saved.id);
        return sendJson(res, 202, { id: saved.id });
      } catch { return sendJson(res, 400, { error: "invalid_json" }); }
    }
    if (req.method === "POST" && /^\/api\/reviews\/[^/]+\/answer$/.test(url.pathname)) {
      try {
        const cardId = decodeURIComponent(url.pathname.split("/")[3]!);
        const body = await readJson(req);
        if (typeof body.answer !== "string" || !body.answer.trim() || body.answer.length > 4000) {
          return sendJson(res, 400, { error: "invalid_answer" });
        }
        const id = deps.store.saveReviewAnswer(cardId, body.answer.trim(), new Date().toISOString());
        if (id === null) return sendJson(res, 409, { error: "review_not_due" });
        const worker = deps.getWorker?.() ?? deps.worker;
        if (worker) void evaluateAnswer(deps.store, worker, id);
        else deps.store.setEvaluation(id, null);
        return sendJson(res, 202, { id });
      } catch { return sendJson(res, 400, { error: "invalid_json" }); }
    }
    if (req.method === "POST" && /^\/api\/answers\/\d+\/task$/.test(url.pathname)) {
      const id = Number(url.pathname.split("/")[3]);
      return deps.store.chooseTask(id, new Date().toISOString())
        ? sendJson(res, 201, { ok: true }) : sendJson(res, 409, { error: "task_unavailable" });
    }
    if (req.method === "POST" && /^\/api\/tasks\/\d+\/follow-up$/.test(url.pathname)) {
      try {
        const id = Number(url.pathname.split("/")[3]);
        const body = await readJson(req);
        if (!["done", "not_done", "skipped"].includes(body.status as string)
          || (body.result !== undefined && (typeof body.result !== "string" || body.result.length > 4000))) {
          return sendJson(res, 400, { error: "invalid_task_follow_up" });
        }
        return deps.store.followUpTask(id, body.status as "done" | "not_done" | "skipped", typeof body.result === "string" ? body.result.trim() : null, new Date().toISOString())
          ? sendJson(res, 200, { ok: true }) : sendJson(res, 409, { error: "task_unavailable" });
      } catch { return sendJson(res, 400, { error: "invalid_json" }); }
    }
    if (req.method === "POST" && /^\/api\/answers\/\d+\/feedback$/.test(url.pathname)) {
      try {
        const id = Number(url.pathname.split("/")[3]);
        const body = await readJson(req);
        const validReasons = ["주제가 안 맞음", "설명이 별로"];
        if (!deps.store.getAnswer(id) || deps.store.getKnownCheck(deps.store.getAnswer(id)!.card_id)
          || !["어려움", "딱 좋음", "쉬움", "이미 앎", "도움 안 됨"].includes(body.feedback as string)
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
    const retry = /^\/api\/answers\/(\d+)\/(follow-up|appeal)\/retry$/.exec(url.pathname);
    if (req.method === "POST" && retry) {
      const id = Number(retry[1]);
      if (!deps.store.getAnswer(id)) return sendJson(res, 404, { error: "not_found" });
      const worker = deps.getWorker?.() ?? deps.worker;
      if (!worker) return sendJson(res, 503, { error: "worker_unavailable" });
      const accepted = retry[2] === "follow-up" ? deps.store.retryFollowUp(id) : deps.store.retryAppeal(id);
      if (!accepted) return sendJson(res, 409, { error: "retry_unavailable" });
      if (retry[2] === "follow-up") void generateFollowUp(deps.store, worker, id);
      else void reviewAppeal(deps.store, worker, id);
      return sendJson(res, 202, { ok: true });
    }
    if (req.method !== "GET") return sendJson(res, 405, { error: "method_not_allowed" });

    if (url.pathname === "/api/health") {
      return sendJson(res, 200, { ok: true, vaultConfigured: deps.getSettings ? deps.getSettings().vaultPath !== null : deps.vaultConfigured });
    }
    if (url.pathname === "/api/settings" && deps.getSettings) {
      const settings = deps.getSettings();
      // 폰에는 PC의 로컬 경로를 보내지 않는다(명세 13장 최소 내용).
      return sendJson(res, 200, { settings: local ? settings : { vaultConnected: settings.vaultPath !== null, aiTool: settings.aiTool,
        aiDailyLimit: settings.aiDailyLimit, prefetchCards: settings.prefetchCards } });
    }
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
        example: r.example, question: r.question, rubric: JSON.parse(r.rubric_json), modelAnswer: r.model_answer, task: r.task_text, sourcePath: r.source_path,
        knownCheck: !!deps.store.getKnownCheck(r.id) }));
      return sendJson(res, 200, { cards });
    }
    if (url.pathname === "/api/tasks/pending") return sendJson(res, 200, { tasks: deps.store.pendingTasks() });
    if (url.pathname === "/api/reviews/due") {
      return sendJson(res, 200, { reviews: deps.store.dueReviews(new Date().toISOString()).map((row) => ({
        cardId: row.card_id, title: row.title, question: row.question, rubric: JSON.parse(row.rubric_json),
        modelAnswer: row.model_answer, dueAt: row.due_at,
      })) });
    }
    if (/^\/api\/answers\/\d+$/.test(url.pathname)) {
      const id = Number(url.pathname.split("/")[3]);
      const answer = deps.store.getAnswer(id);
      const appeal = deps.store.getAppeal(id);
      return answer ? sendJson(res, 200, { answer: { id: answer.id, evaluationStatus: answer.evaluation_status,
        evaluation: answer.evaluation_json ? JSON.parse(answer.evaluation_json) : null, feedback: answer.feedback,
        followUp: deps.store.getFollowUp(id), knownCheck: deps.store.getKnownCheck(answer.card_id)?.status ?? null,
        review: deps.store.getReviewAttempt(id)?.status ?? null,
        appeal: appeal ? { reason: appeal.reason, status: appeal.status,
          evaluation: appeal.evaluation_json ? JSON.parse(appeal.evaluation_json) : null } : null } }) : sendJson(res, 404, { error: "not_found" });
    }
    if (url.pathname.startsWith("/api/")) return sendJson(res, 404, { error: "not_found" });

    if (!deps.webDir) return sendJson(res, 404, { error: "web_not_built" });
    const rel = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
    const abs = path.resolve(deps.webDir, "." + rel);
    if (!abs.startsWith(path.resolve(deps.webDir) + path.sep)) return sendJson(res, 403, { error: "forbidden" });
    try {
      const body = await fs.readFile(abs);
      res.writeHead(200, { "content-type": MIME[path.extname(abs)] ?? "application/octet-stream",
        ...(NO_CACHE.has(rel) ? { "cache-control": "no-cache" } : {}) });
      res.end(body);
    } catch {
      const index = await fs.readFile(path.join(deps.webDir, "index.html")).catch(() => null);
      if (!index) return sendJson(res, 404, { error: "not_found" });
      res.writeHead(200, { "content-type": MIME[".html"]!, "cache-control": "no-cache" });
      res.end(index);
    }
  });
}
