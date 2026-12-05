import type { Store } from "./db/store.js";
import type { LearningWorker } from "./ai/worker.js";
import { generateCards } from "./ai/cards.js";
import { ingestIncidents } from "./pipeline.js";
import { FsVaultReader } from "./vault/reader.js";

export type PrepareState = {
  status: "idle" | "running" | "done" | "deferred" | "failed" | "stopped";
  stage: "scan" | "classify" | "generate" | null;
  processed: number;
  pending: number;
  remainingCalls: number;
  message: string;
};

/** 서버 수명 동안 한 작업만 실행하고 상태는 DB에 남긴다. */
export class Preparation {
  private state: PrepareState;
  private stopRequested = false;

  constructor(private readonly store: Store, private readonly getWorker: () => LearningWorker, private readonly getVaultPath: () => string | null,
    private readonly getLimit: () => number, private readonly getPrefetch: () => number) {
    const saved = store.getMeta("preparation_state");
    this.state = saved ? JSON.parse(saved) as PrepareState : { status: "idle", stage: null, processed: 0, pending: 0, remainingCalls: 0, message: "" };
    if (this.state.status === "running") this.update({ status: "failed", message: "서버가 다시 시작되어 작업이 중단되었습니다. 다시 실행할 수 있습니다." });
  }

  private update(partial: Partial<PrepareState>): void {
    this.state = { ...this.state, ...partial };
    this.store.setMeta("preparation_state", JSON.stringify(this.state));
  }

  snapshot(): PrepareState {
    const day = new Date().toLocaleDateString("sv-SE");
    const used = this.store.allJobs().filter((job) => job.day === day && job.error_code !== "not_configured").length;
    return { ...this.state, pending: this.store.unclassifiedIncidents().length, remainingCalls: Math.max(0, this.getLimit() - used) };
  }

  start(): boolean {
    if (this.state.status === "running") return false;
    const root = this.getVaultPath();
    if (!root) throw new Error("먼저 지식 DB를 연결해 주세요.");
    this.stopRequested = false;
    this.update({ status: "running", stage: "scan", processed: 0, message: "새 기록을 읽는 중입니다." });
    void this.run(root);
    return true;
  }

  stop(): void { if (this.state.status === "running") this.stopRequested = true; }

  private async run(root: string): Promise<void> {
    try {
      const scan = await ingestIncidents(new FsVaultReader(root), this.store);
      this.update({ processed: scan.incidentsInserted, stage: "classify", message: "막힘을 분류하는 중입니다." });
      if (this.stopRequested) return this.update({ status: "stopped", stage: null, message: "작업을 멈췄습니다." });
      const classification = await this.getWorker().classifyPending(() => this.stopRequested, () => this.update({ processed: this.state.processed + 1 }));
      if (this.stopRequested) return this.update({ status: "stopped", stage: null, message: "작업을 멈췄습니다." });
      if (classification.deferred) return this.update({ status: "deferred", stage: null, message: "하루 호출 한도에 도달해 다음 준비로 미뤘습니다." });
      this.update({ stage: "generate", message: "카드를 만드는 중입니다." });
      const cards = await generateCards(this.store, this.getWorker(), this.getPrefetch(), () => this.stopRequested,
        () => this.update({ processed: this.state.processed + 1 }));
      if (this.stopRequested) return this.update({ status: "stopped", stage: null, message: "작업을 멈췄습니다." });
      if (cards.deferred) return this.update({ status: "deferred", stage: null, message: "하루 호출 한도에 도달해 다음 준비로 미뤘습니다." });
      if (classification.failed || cards.failed) return this.update({ status: "failed", stage: null, message: `분류 ${classification.failed}건, 카드 ${cards.failed}건을 처리하지 못했습니다.` });
      this.update({ status: "done", stage: null, message: `학습 준비를 마쳤습니다. 카드 ${cards.generated}장을 만들었습니다.` });
    } catch (error) { this.update({ status: "failed", stage: null, message: error instanceof Error ? error.message : "학습 준비에 실패했습니다." }); }
  }
}
