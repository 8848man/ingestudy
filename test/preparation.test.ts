import { expect, it } from "vitest";
import { Store } from "../src/core/db/store.js";
import { Preparation } from "../src/core/prepare.js";
import type { LearningWorker } from "../src/core/ai/worker.js";
import { copyFixtureVault } from "./helpers.js";

it("준비 작업은 동시에 하나만 시작하고 상태를 DB에서 복구한다", async () => {
  const vault = copyFixtureVault();
  const store = new Store();
  const worker = { classifyPending: async () => ({ classified: 0, deferred: 0, failed: 0 }) } as LearningWorker;
  const preparation = new Preparation(store, () => worker, () => vault.root, () => 20, () => 0);
  try {
    expect(preparation.start()).toBe(true);
    expect(preparation.start()).toBe(false);
    for (let i = 0; i < 100 && preparation.snapshot().status === "running"; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(preparation.snapshot().status).toBe("done");
    expect(new Preparation(store, () => worker, () => vault.root, () => 20, () => 0).snapshot().status).toBe("done");
  } finally { store.close(); vault.cleanup(); }
});

it.each([
  [{ classified: 0, deferred: 1, failed: 0 }, "deferred"],
  [{ classified: 0, deferred: 0, failed: 1 }, "failed"],
] as const)("분류 결과 %j를 %s 상태로 표시한다", async (result, expected) => {
  const vault = copyFixtureVault();
  const store = new Store();
  const worker = { classifyPending: async () => result } as LearningWorker;
  const preparation = new Preparation(store, () => worker, () => vault.root, () => 20, () => 0);
  try {
    preparation.start();
    for (let i = 0; i < 100 && preparation.snapshot().status === "running"; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(preparation.snapshot().status).toBe(expected);
  } finally { store.close(); vault.cleanup(); }
});

it("멈추기는 진행 중 호출 뒤의 다음 단계를 막는다", async () => {
  const vault = copyFixtureVault();
  const store = new Store();
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const worker = { classifyPending: async () => { await gate; return { classified: 0, deferred: 0, failed: 0 }; } } as LearningWorker;
  const preparation = new Preparation(store, () => worker, () => vault.root, () => 20, () => 0);
  try {
    preparation.start();
    for (let i = 0; i < 100 && preparation.snapshot().stage !== "classify"; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(preparation.snapshot().stage).toBe("classify");
    preparation.stop();
    release?.();
    for (let i = 0; i < 100 && preparation.snapshot().status === "running"; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(preparation.snapshot().status).toBe("stopped");
  } finally { store.close(); vault.cleanup(); }
});
