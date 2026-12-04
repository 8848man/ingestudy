import { describe, expect, it } from "vitest";

import { categoryLabel, evaluationSummary, followUpMessage, isLearningCategory, nextCardIndex, studyPhase, verdictClass } from "../src/web/studyFlow.js";

const base = { loaded: true, cardCount: 3, questionOpen: false, submitted: false, feedbackOpen: false, feedbackSent: null };

describe("폰 학습 흐름 단계 (docs/ux-flow.md 1.2)", () => {
  it("불러오기 전에는 loading, 카드가 없으면 empty", () => {
    expect(studyPhase({ ...base, loaded: false })).toBe("loading");
    expect(studyPhase({ ...base, cardCount: 0 })).toBe("empty");
  });

  it("카드 → 문제 → 확인 → 피드백 순서로 진행한다", () => {
    expect(studyPhase(base)).toBe("card");
    expect(studyPhase({ ...base, questionOpen: true })).toBe("question");
    expect(studyPhase({ ...base, questionOpen: true, submitted: true })).toBe("check");
    expect(studyPhase({ ...base, questionOpen: true, submitted: true, feedbackOpen: true })).toBe("feedback");
  });

  it("딱 좋음 외 피드백을 보내면 다음 세트 준비 화면, 딱 좋음은 아니다", () => {
    for (const feedback of ["어려움", "쉬움", "이미 앎", "도움 안 됨"]) {
      expect(studyPhase({ ...base, submitted: true, feedbackOpen: true, feedbackSent: feedback })).toBe("regen");
    }
    expect(studyPhase({ ...base, submitted: true, feedbackOpen: true, feedbackSent: "딱 좋음" })).toBe("feedback");
  });
});

describe("다음 세트 보류·실패 때 넘어갈 카드", () => {
  const cards = [{ id: "a" }, { id: "b" }, { id: "c" }];
  it("현재 카드 다음, 마지막이면 처음으로", () => {
    expect(nextCardIndex(cards, "a")).toBe(1);
    expect(nextCardIndex(cards, "c")).toBe(0);
  });
  it("현재 카드가 없거나 대기열이 비면 0", () => {
    expect(nextCardIndex(cards, "x")).toBe(0);
    expect(nextCardIndex(cards, null)).toBe(0);
    expect(nextCardIndex([], "a")).toBe(0);
  });
});

describe("표시 문구", () => {
  it("평가 판정과 요약", () => {
    expect(verdictClass("충족")).toBe("met");
    expect(verdictClass("부분")).toBe("partial");
    expect(verdictClass("미충족")).toBe("miss");
    expect(evaluationSummary({ criteria: [{ criterion: "가", status: "충족", evidence: "" }, { criterion: "나", status: "부분", evidence: "" }] })).toBe("기준 2개 중 1개 충족");
    expect(evaluationSummary(null)).toBeNull();
  });

  it("후속 생성 상태별 문구는 서버 사유를 우선한다", () => {
    expect(followUpMessage("pending", null).title).toBe("문제를 가져오는 중이에요");
    expect(followUpMessage("deferred", "한도 도달").detail).toBe("한도 도달");
    expect(followUpMessage("failed", null).title).toContain("만들지 못했");
    expect(followUpMessage("ready", null).title).toContain("준비");
  });

  it("막힘 분류 이름과 학습 후보 여부 (명세 4.1)", () => {
    expect(categoryLabel("concept_gap")).toBe("개념 부족");
    expect(categoryLabel(null)).toBe("미분류");
    expect(isLearningCategory("tool_usage")).toBe(true);
    expect(isLearningCategory("missing_procedure")).toBe(false);
  });
});
