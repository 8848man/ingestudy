import { describe, expect, it } from "vitest";
import { CliRunner, type AiRunner } from "../src/core/ai/runner.js";
import { LearningWorker, redactForAi } from "../src/core/ai/worker.js";
import { Store } from "../src/core/db/store.js";
import { ingestIncidents } from "../src/core/pipeline.js";
import { FsVaultReader } from "../src/core/vault/reader.js";
import { copyFixtureVault } from "./helpers.js";

describe("학습 작업자", () => {
  it("CLI에 프롬프트를 stdin으로 전달하고 실패를 결과로 돌려준다", async () => {
    const calls: unknown[][] = [];
    const runner = new CliRunner("claude", async (...args) => {
      calls.push(args);
      return { stdout: '{"category":"concept_gap","confidence":0.8}', code: 0, timedOut: false };
    });
    const result = await runner.run({ kind: "classify", trigger: "batch", prompt: "합성 막힘" });
    expect(result.ok).toBe(true);
    expect(calls[0]?.slice(0, 3)).toEqual(["claude", ["-p"], "합성 막힘"]);
    const failed = await new CliRunner("codex", async () => ({ stdout: "", code: 2, timedOut: false })).run({ kind: "evaluate", trigger: "feedback", prompt: "합성 답" });
    expect(failed.error?.code).toBe("failed");
  });

  it("미분류 사건만 분류하고 하루 상한·호출 기록을 유지한다", async () => {
    const fixture = copyFixtureVault();
    const store = new Store();
    try {
      await ingestIncidents(new FsVaultReader(fixture.root), store, "2026-12-04T00:00:00Z");
      let calls = 0;
      const runner: AiRunner = {
        name: "fake-cli",
        async run() { calls++; return { ok: true, tool: "fake-cli", durationMs: 4, output: '{"category":"tool_usage","confidence":0.7}' }; },
      };
      const clock = () => new Date("2026-12-04T12:00:00");
      const worker = new LearningWorker(store, runner, 2, clock);
      expect(await worker.classifyPending()).toEqual({ classified: 2, deferred: 8, failed: 0 });
      expect(calls).toBe(2);
      expect(store.allJobs()).toHaveLength(2);
      expect(store.activeIncidents().filter((r) => r.category === "tool_usage")).toHaveLength(2);
      expect(await worker.classifyPending()).toEqual({ classified: 0, deferred: 8, failed: 0 });
      expect(calls).toBe(2);
    } finally { store.close(); fixture.cleanup(); }
  });

  it("잘못된 분류는 실패로 기록하고 원본 사건을 미분류로 둔다", async () => {
    const fixture = copyFixtureVault();
    const store = new Store();
    try {
      await ingestIncidents(new FsVaultReader(fixture.root), store);
      const runner: AiRunner = { name: "fake-cli", async run() { return { ok: true, tool: "fake-cli", durationMs: 2, output: '{"category":"unknown","confidence":0.7}' }; } };
      const result = await new LearningWorker(store, runner, 1).classifyPending();
      expect(result).toEqual({ classified: 0, deferred: 9, failed: 1 });
      expect(store.allJobs()[0]?.status).toBe("failed");
      expect(store.activeIncidents().every((r) => r.category === null)).toBe(true);
    } finally { store.close(); fixture.cleanup(); }
  });

  it("프롬프트에서 알려진 비밀·연락처 패턴을 가린다", () => {
    expect(redactForAi("token=abc123 user@example.com 010-1234-5678")).toBe("token=[REDACTED:secret] [REDACTED:email] [REDACTED:phone]");
  });
});
