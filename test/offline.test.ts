import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { Store } from "../src/core/db/store.js";
import { ingestIncidents } from "../src/core/pipeline.js";
import { FsVaultReader } from "../src/core/vault/reader.js";
import { createServer } from "../src/server/app.js";
import {
  type KeyValueStorage, type Post, OFFLINE_CARD_LIMIT, connectionLabel, flushOutbox, loadOfflineCards, loadOutbox, newClientId,
  offlineQueue, queueAnswer, queueFeedback, queueTask, saveOfflineCards,
} from "../src/web/offline.js";
import type { Card } from "../src/web/studyFlow.js";
import { copyFixtureVault } from "./helpers.js";

class MemoryStorage implements KeyValueStorage {
  private readonly map = new Map<string, string>();
  getItem(key: string) { return this.map.get(key) ?? null; }
  setItem(key: string, value: string) { this.map.set(key, value); }
  removeItem(key: string) { this.map.delete(key); }
}

function card(id: string): Card {
  return { id, title: `합성 카드 ${id}`, reason: "합성 근거", explanation: "설명", example: "예시", question: "질문", rubric: ["원인"], modelAnswer: "모범 답안", sourcePath: "projects/demo/x.md" };
}

function reply(status: number, body: unknown = {}) { return { status, json: async () => body }; }

describe("오프라인 카드 저장", () => {
  it("다음 카드 N장(기본 3)만 저장하고, 답한 카드는 대기열에서 뺀다", () => {
    const storage = new MemoryStorage();
    saveOfflineCards(storage, ["a", "b", "c", "d", "e"].map(card));
    expect(OFFLINE_CARD_LIMIT).toBe(3);
    expect(loadOfflineCards(storage).map((c) => c.id)).toEqual(["a", "b", "c"]);
    queueAnswer(storage, { clientId: "client-0001", cardId: "a", answer: "합성 답", createdAt: "2026-12-07T00:00:00Z" });
    expect(offlineQueue(storage).map((c) => c.id)).toEqual(["b", "c"]);
  });

  it("깨진 저장값은 빈 목록으로 읽는다", () => {
    const storage = new MemoryStorage();
    storage.setItem("ingestudy-offline-cards", "{깨짐");
    storage.setItem("ingestudy-outbox", "\"문자열\"");
    expect(loadOfflineCards(storage)).toEqual([]);
    expect(loadOutbox(storage)).toEqual([]);
  });

  it("연결 상태 문구", () => {
    expect(connectionLabel(true, 3, 0)).toBe("PC 연결됨");
    expect(connectionLabel(false, 2, 0)).toBe("오프라인 · 저장된 카드 2장");
    expect(connectionLabel(false, 2, 1)).toBe("오프라인 · 저장된 카드 2장 · 미전송 답변 1개");
    expect(connectionLabel(true, 0, 2)).toBe("PC 연결됨 · 미전송 답변 2개");
  });

  it("clientId는 서버 형식(영문·숫자·하이픈 8~64자)을 따른다", () => {
    expect(newClientId()).toMatch(/^[A-Za-z0-9-]{8,64}$/);
  });
});

describe("미전송 답변 올리기", () => {
  it("오프라인 답과 선택한 task를 순서대로 올린다", async () => {
    const storage = new MemoryStorage();
    queueAnswer(storage, { clientId: "client-task-1", cardId: "a", answer: "합성 답", createdAt: "t" });
    queueTask(storage, { clientId: "client-task-1", cardId: "a" });
    const calls: string[] = [];
    const result = await flushOutbox(storage, async (path) => {
      calls.push(path);
      return path === "/api/answers" ? reply(202, { id: 7 }) : reply(201);
    });
    expect(calls).toEqual(["/api/answers", "/api/answers/7/task"]);
    expect(result).toEqual({ uploaded: { "client-task-1": 7 }, rejected: 0, stopped: false });
    expect(loadOutbox(storage)).toEqual([]);
  });

  it("이미 올라간 답의 task만 보내고 409도 완료로 처리한다", async () => {
    const storage = new MemoryStorage();
    queueTask(storage, { clientId: "client-task-2", cardId: "a", answerId: 9 });
    const calls: string[] = [];
    const result = await flushOutbox(storage, async (path) => { calls.push(path); return reply(409); });
    expect(calls).toEqual(["/api/answers/9/task"]);
    expect(result.stopped).toBe(false);
    expect(loadOutbox(storage)).toEqual([]);
  });

  it("task 전송이 5xx로 실패하면 선택을 남겨 다음 연결에서 다시 보낸다", async () => {
    const storage = new MemoryStorage();
    queueTask(storage, { clientId: "client-task-3", cardId: "a", answerId: 11 });
    expect((await flushOutbox(storage, async () => reply(503))).stopped).toBe(true);
    expect(loadOutbox(storage)).toMatchObject([{ clientId: "client-task-3", answerId: 11, taskChosen: true }]);
    expect((await flushOutbox(storage, async () => reply(201))).stopped).toBe(false);
    expect(loadOutbox(storage)).toEqual([]);
  });

  it("답과 피드백을 차례로 올리고 목록을 비운다", async () => {
    const storage = new MemoryStorage();
    queueAnswer(storage, { clientId: "client-0001", cardId: "a", answer: "합성 답", createdAt: "t" });
    queueFeedback(storage, { clientId: "client-0001", cardId: "a" }, { feedback: "딱 좋음", note: "" });
    const calls: Array<[string, unknown]> = [];
    const post: Post = async (path, body) => { calls.push([path, body]); return path === "/api/answers" ? reply(202, { id: 7 }) : reply(200); };
    const result = await flushOutbox(storage, post);
    expect(result).toEqual({ uploaded: { "client-0001": 7 }, rejected: 0, stopped: false });
    expect(calls).toEqual([
      ["/api/answers", { cardId: "a", answer: "합성 답", clientId: "client-0001" }],
      ["/api/answers/7/feedback", { feedback: "딱 좋음", note: "" }],
    ]);
    expect(loadOutbox(storage)).toEqual([]);
  });

  it("연결이 끊기면 멈추고 남은 항목을 지킨다. 답이 올라간 뒤 끊기면 피드백만 남는다", async () => {
    const storage = new MemoryStorage();
    queueAnswer(storage, { clientId: "client-0001", cardId: "a", answer: "답 1", createdAt: "t" });
    queueFeedback(storage, { clientId: "client-0001", cardId: "a" }, { feedback: "어려움", note: "" });
    queueAnswer(storage, { clientId: "client-0002", cardId: "b", answer: "답 2", createdAt: "t" });
    const post: Post = async (path) => { if (path === "/api/answers") return reply(202, { id: 9 }); throw new TypeError("network"); };
    const result = await flushOutbox(storage, post);
    expect(result.stopped).toBe(true);
    const left = loadOutbox(storage);
    expect(left).toHaveLength(2);
    expect(left[0]).toMatchObject({ clientId: "client-0001", answerId: 9, feedback: { feedback: "어려움" } });
    expect(left[1]).toMatchObject({ clientId: "client-0002" });
    expect(left[1]!.answerId).toBeUndefined();
  });

  it("이미 저장된 피드백(409)은 보낸 것으로 보고, 서버가 거절한 답(400)은 빼고 센다", async () => {
    const storage = new MemoryStorage();
    queueFeedback(storage, { clientId: "client-0001", cardId: "a", answerId: 3 }, { feedback: "쉬움", note: "" });
    queueAnswer(storage, { clientId: "client-0002", cardId: "gone", answer: "답", createdAt: "t" });
    const post: Post = async (path) => path === "/api/answers" ? reply(400) : reply(409);
    const result = await flushOutbox(storage, post);
    expect(result).toEqual({ uploaded: {}, rejected: 1, stopped: false });
    expect(loadOutbox(storage)).toEqual([]);
  });

  it("401·5xx면 멈춘다", async () => {
    const storage = new MemoryStorage();
    queueAnswer(storage, { clientId: "client-0001", cardId: "a", answer: "답", createdAt: "t" });
    expect((await flushOutbox(storage, async () => reply(401))).stopped).toBe(true);
    expect((await flushOutbox(storage, async () => reply(503))).stopped).toBe(true);
    expect(loadOutbox(storage)).toHaveLength(1);
  });

  it("올리는 사이 붙인 피드백을 덮어쓰지 않는다", async () => {
    const storage = new MemoryStorage();
    queueAnswer(storage, { clientId: "client-0001", cardId: "a", answer: "답", createdAt: "t" });
    const paths: string[] = [];
    const post: Post = async (path) => {
      paths.push(path);
      if (path === "/api/answers") { queueFeedback(storage, { clientId: "client-0001", cardId: "a" }, { feedback: "딱 좋음", note: "" }); return reply(202, { id: 5 }); }
      return reply(200);
    };
    await flushOutbox(storage, post);
    expect(paths).toEqual(["/api/answers", "/api/answers/5/feedback"]);
    expect(loadOutbox(storage)).toEqual([]);
  });
});

describe("POST /api/answers clientId", () => {
  it("같은 clientId는 한 번만 저장하고, 대기열에서 빠진 카드의 오프라인 답도 받는다", async () => {
    const fixture = copyFixtureVault();
    const store = new Store();
    const server = createServer({ store, webDir: null, vaultConfigured: true });
    try {
      await ingestIncidents(new FsVaultReader(fixture.root), store);
      const incident = store.activeIncidents()[0]!;
      store.saveCard({ id: "base", incident_id: incident.id, title: "합성 카드", reason: "합성 근거", explanation: "설명", example: "예시",
        question: "질문", rubric_json: JSON.stringify(["원인"]), model_answer: "모범 답안", source_path: incident.source_path }, new Date().toISOString());
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/answers`;
      const send = (body: unknown) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

      const first = await send({ cardId: "base", answer: "합성 답", clientId: "client-0001" });
      expect(first.status).toBe(202);
      const { id } = await first.json() as { id: number };
      const again = await send({ cardId: "base", answer: "합성 답", clientId: "client-0001" });
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual({ id, duplicate: true });
      // 이미 받은 clientId면 답 내용 없이도 처음 id를 돌려준다(피드백만 남은 항목).
      expect(await (await send({ cardId: "base", answer: "", clientId: "client-0001" })).json()).toEqual({ id, duplicate: true });
      expect((store.db.prepare("SELECT count(*) AS n FROM answer").get() as { n: number }).n).toBe(1);

      store.completeQueueCard("base");
      expect((await send({ cardId: "base", answer: "답" })).status).toBe(400);
      expect((await send({ cardId: "base", answer: "오프라인 답", clientId: "client-0002" })).status).toBe(202);
      expect((await send({ cardId: "missing", answer: "답", clientId: "client-0003" })).status).toBe(400);
      expect((await send({ cardId: "base", answer: "답", clientId: "x" })).status).toBe(400);
    } finally { server.close(); store.close(); fixture.cleanup(); }
  });
});
