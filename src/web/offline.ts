/**
 * 폰 오프라인 저장(명세 3장·11장): 다음 카드 N장(기본 3)과 미전송 답변을 이 기기에 저장한다.
 * PC 연결이 끊겨도 저장된 카드로 학습하고, 연결되면 미전송 답변·피드백을 올린다.
 * 저장소는 브라우저 localStorage(주소·브라우저마다 따로)다. 서비스 워커는 API 응답을 저장하지 않는다.
 * 시험(test/offline.test.ts)을 위해 저장소와 전송 함수를 인자로 받는 순수 함수로 둔다.
 */
import type { Card } from "./studyFlow.js";

export const OFFLINE_CARD_LIMIT = 3;
const CARDS_KEY = "ingestudy-offline-cards";
const OUTBOX_KEY = "ingestudy-outbox";

/** 저장된 카드·미전송 답변이 바뀌면 화면에 알리는 이벤트 */
export const OFFLINE_EVENT = "ingestudy:offline";

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface QueuedFeedback { feedback: string; note: string; reason?: string }

/** 아직 PC에 올리지 못한 답변 하나. answerId가 있으면 답은 이미 올라갔고 피드백만 남은 것이다. */
export interface PendingAnswer {
  clientId: string;
  cardId: string;
  answer: string;
  createdAt: string;
  answerId?: number;
  feedback?: QueuedFeedback;
  taskChosen?: true;
}

function readJson<T>(storage: KeyValueStorage, key: string, fallback: T): T {
  try {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) as T : fallback;
  } catch { return fallback; }
}

export function saveOfflineCards(storage: KeyValueStorage, cards: ReadonlyArray<Card>, limit = OFFLINE_CARD_LIMIT): void {
  storage.setItem(CARDS_KEY, JSON.stringify(cards.slice(0, limit)));
}

export function loadOfflineCards(storage: KeyValueStorage): Card[] {
  const cards = readJson<unknown>(storage, CARDS_KEY, []);
  return Array.isArray(cards) ? cards as Card[] : [];
}

export function clearOfflineCards(storage: KeyValueStorage): void {
  storage.removeItem(CARDS_KEY);
}

export function loadOutbox(storage: KeyValueStorage): PendingAnswer[] {
  const items = readJson<unknown>(storage, OUTBOX_KEY, []);
  return Array.isArray(items) ? items as PendingAnswer[] : [];
}

function saveOutbox(storage: KeyValueStorage, items: PendingAnswer[]): void {
  if (items.length === 0) storage.removeItem(OUTBOX_KEY);
  else storage.setItem(OUTBOX_KEY, JSON.stringify(items));
}

/** 오프라인에서 쓴 답을 미전송 목록에 넣는다. */
export function queueAnswer(storage: KeyValueStorage, item: Omit<PendingAnswer, "answerId" | "feedback">): void {
  saveOutbox(storage, [...loadOutbox(storage).filter((entry) => entry.clientId !== item.clientId), item]);
}

/**
 * 피드백을 미전송 목록에 붙인다. 답이 아직 안 올라갔으면 그 항목에 붙이고,
 * 답은 올라갔는데(answerId) 피드백 전송만 실패했으면 피드백 전용 항목을 만든다.
 */
export function queueFeedback(storage: KeyValueStorage, target: { clientId: string; cardId: string; answerId?: number }, feedback: QueuedFeedback): void {
  const items = loadOutbox(storage);
  const index = items.findIndex((entry) => entry.clientId === target.clientId);
  if (index >= 0) items[index] = { ...items[index]!, feedback };
  else items.push({ clientId: target.clientId, cardId: target.cardId, answer: "", createdAt: new Date().toISOString(), answerId: target.answerId, feedback });
  saveOutbox(storage, items);
}

/** 선택한 실행 task를 답과 함께, 또는 이미 올라간 답의 id와 함께 보관한다. */
export function queueTask(storage: KeyValueStorage, target: { clientId: string; cardId: string; answerId?: number }): void {
  const items = loadOutbox(storage);
  const index = items.findIndex((entry) => entry.clientId === target.clientId);
  if (index >= 0) items[index] = { ...items[index]!, taskChosen: true };
  else items.push({ clientId: target.clientId, cardId: target.cardId, answer: "", createdAt: new Date().toISOString(), answerId: target.answerId, taskChosen: true });
  saveOutbox(storage, items);
}

/** 저장된 카드 가운데 이미 답한(미전송 목록에 있는) 카드를 뺀 학습 대기열 */
export function offlineQueue(storage: KeyValueStorage): Card[] {
  const answered = new Set(loadOutbox(storage).map((item) => item.cardId));
  return loadOfflineCards(storage).filter((card) => !answered.has(card.id));
}

export type Post = (path: string, body: unknown) => Promise<{ status: number; json(): Promise<unknown> }>;

export interface FlushResult {
  /** 이번에 올린 답: clientId → 서버 답변 id */
  uploaded: Record<string, number>;
  /** 서버가 받지 않아(잘못된 요청) 목록에서 뺀 항목 수 */
  rejected: number;
  /** 연결이 끊겨 멈췄는가 */
  stopped: boolean;
}

/**
 * 미전송 답변·피드백을 차례로 올린다. 답은 clientId로 보내 서버가 중복을 막는다(다시 보내도 한 번만 저장).
 * 연결 오류·401·5xx면 그 자리에서 멈추고 남은 항목은 다음 연결 때 보낸다.
 */
export async function flushOutbox(storage: KeyValueStorage, post: Post): Promise<FlushResult> {
  const result: FlushResult = { uploaded: {}, rejected: 0, stopped: false };
  for (const { clientId } of loadOutbox(storage)) {
    try {
      // 보내는 사이 화면이 같은 항목에 피드백을 붙일 수 있어 매번 저장소에서 다시 읽는다.
      let item = findItem(storage, clientId);
      if (!item) continue;
      if (item.answerId === undefined) {
        const res = await post("/api/answers", { cardId: item.cardId, answer: item.answer, clientId });
        if (res.status === 400) { removeItem(storage, clientId); result.rejected++; continue; }
        if (res.status < 200 || res.status >= 300) { result.stopped = true; break; }
        const { id } = await res.json() as { id: number };
        result.uploaded[clientId] = id;
        patchItem(storage, clientId, { answerId: id });
        item = findItem(storage, clientId);
        if (!item) continue;
      }
      if (item.taskChosen) {
        const res = await post(`/api/answers/${item.answerId}/task`, {});
        if (res.status === 400) result.rejected++;
        else if (res.status !== 201 && res.status !== 409) { result.stopped = true; break; }
        patchItem(storage, clientId, { taskChosen: undefined });
        item = findItem(storage, clientId);
        if (!item) continue;
      }
      if (item.feedback) {
        const res = await post(`/api/answers/${item.answerId}/feedback`, item.feedback);
        // 409: 이미 피드백이 저장됨(앞선 전송의 응답만 놓친 경우)
        if (res.status === 400) result.rejected++;
        else if (res.status !== 200 && res.status !== 409) { result.stopped = true; break; }
        removeItem(storage, clientId);
      } else {
        // 답만 올라갔고 피드백은 아직 없다: 목록에서 빼고, 이후 피드백은 화면이 서버 id로 바로 보낸다.
        removeItem(storage, clientId);
      }
    } catch { result.stopped = true; break; }
  }
  return result;
}

function findItem(storage: KeyValueStorage, clientId: string): PendingAnswer | undefined {
  return loadOutbox(storage).find((entry) => entry.clientId === clientId);
}

function patchItem(storage: KeyValueStorage, clientId: string, patch: Partial<PendingAnswer>): void {
  saveOutbox(storage, loadOutbox(storage).map((entry) => entry.clientId === clientId ? { ...entry, ...patch } : entry));
}

function removeItem(storage: KeyValueStorage, clientId: string): void {
  saveOutbox(storage, loadOutbox(storage).filter((entry) => entry.clientId !== clientId));
}

/** 답 하나를 구별하는 id. 폰의 LAN 주소(http)는 안전한 컨텍스트가 아니라 crypto.randomUUID가 없을 수 있다. */
export function newClientId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** 연결 상태 표시 문구(명세 11장: `PC 연결됨` / `오프라인 · 저장된 카드 N장` / `미전송 답변 N개`) */
export function connectionLabel(online: boolean, cachedCards: number, unsent: number): string {
  const base = online ? "PC 연결됨" : `오프라인 · 저장된 카드 ${cachedCards}장`;
  return unsent > 0 ? `${base} · 미전송 답변 ${unsent}개` : base;
}
