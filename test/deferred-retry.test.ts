import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { Store } from "../src/core/db/store.js";
import { LearningWorker } from "../src/core/ai/worker.js";
import type { AiRunner } from "../src/core/ai/runner.js";
import { createServer } from "../src/server/app.js";
import { ingestIncidents } from "../src/core/pipeline.js";
import { FsVaultReader } from "../src/core/vault/reader.js";
import { copyFixtureVault } from "./helpers.js";

it("보류된 후속 카드와 실패한 재평가를 한 번씩 다시 처리한다", async () => {
  const fixture = copyFixtureVault();
  const store = new Store();
  let server: ReturnType<typeof createServer> | undefined;
  try {
    await ingestIncidents(new FsVaultReader(fixture.root), store);
    const incident = store.activeIncidents()[0]!;
    const rubric = ["원인", "대책"];
    store.saveCard({ id: "base", incident_id: incident.id, title: "합성 카드", reason: "합성 근거", explanation: "설명",
      example: "예시", question: "질문", rubric_json: JSON.stringify(rubric), model_answer: "모범 답안", source_path: incident.source_path }, new Date().toISOString());
    const id = store.saveAnswer("base", "합성 답안", new Date().toISOString());
    store.setEvaluation(id, JSON.stringify({ criteria: rubric.map((criterion) => ({ criterion, status: "충족", evidence: "합성 답안" })) }));
    store.createFeedback(id, "어려움", null, true, null);
    store.finishFollowUp(id, "deferred", null, "호출 한도");
    store.createAppeal(id, "재평가 요청");
    store.finishAppeal(id, "failed", null);
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const runner: AiRunner = { name: "fake-cli", async run(req) {
      calls++;
      await gate;
      const output = req.kind === "generate_set"
        ? JSON.stringify({ title: "합성 후속", reason: "합성 근거", explanation: "설명", example: "예시", question: "질문", rubric, modelAnswer: "모범 답안" })
        : JSON.stringify({ criteria: rubric.map((criterion) => ({ criterion, status: "충족", evidence: "합성 답안" })) });
      return { ok: true, tool: "fake-cli", durationMs: 1, output };
    } };
    server = createServer({ store, worker: new LearningWorker(store, runner, 10), webDir: null, vaultConfigured: true });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/answers/${id}`;
    expect((await fetch(`${base}/follow-up/retry`, { method: "POST" })).status).toBe(202);
    expect((await fetch(`${base}/follow-up/retry`, { method: "POST" })).status).toBe(409);
    expect((await fetch(`${base}/appeal/retry`, { method: "POST" })).status).toBe(202);
    expect((await fetch(`${base}/appeal/retry`, { method: "POST" })).status).toBe(409);
    expect(calls).toBe(2);
    release();
    for (let i = 0; i < 100 && (store.getFollowUp(id)?.status !== "ready" || store.getAppeal(id)?.status !== "done"); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(store.getFollowUp(id)?.status).toBe("ready");
    expect(store.getAppeal(id)?.status).toBe("done");
    expect(store.getAnswer(id)?.evaluation_json).not.toBeNull();
  } finally { server?.close(); store.close(); fixture.cleanup(); }
});
