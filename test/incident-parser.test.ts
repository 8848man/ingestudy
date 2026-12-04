import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isIncidentSource, parseIncidents, parseMonthlyPath, splitBullets } from "../src/core/incident/parser.js";
import { FIXTURE_VAULT } from "./helpers.js";

const WORK = "projects/demo-app/작업 방식 메모/2026-11.md";
const ISSUES = "projects/demo-app/해결된 이슈/2026-11.md";
const read = (rel: string) => readFileSync(path.join(FIXTURE_VAULT, rel), "utf8");

describe("parseMonthlyPath", () => {
  it("월별 기록 경로와 시리즈 번호를 읽는다", () => {
    expect(parseMonthlyPath(WORK)).toEqual({ projectSlug: "demo-app", section: "작업 방식 메모", month: "2026-11", part: 1 });
    expect(parseMonthlyPath("projects/demo-app/작업 방식 메모/2026-11-2.md")?.part).toBe(2);
    expect(parseMonthlyPath("projects/demo-app.md")).toBeNull();
    expect(parseMonthlyPath("wiki/index.md")).toBeNull();
  });

  it("작업 방식 메모·해결된 이슈만 Incident 출처다", () => {
    expect(isIncidentSource(WORK)).toBe(true);
    expect(isIncidentSource(ISSUES)).toBe(true);
    expect(isIncidentSource("projects/demo-app/결정 로그/2026-11.md")).toBe(false);
    // NFD로 들어온 경로도 같은 파일로 본다 (macOS 파일 이름)
    expect(isIncidentSource(WORK.normalize("NFD"))).toBe(true);
  });
});

describe("splitBullets", () => {
  it("frontmatter를 건너뛰고 들여쓴 줄을 같은 항목으로 묶는다", () => {
    const items = splitBullets("---\na: 1\n---\n# t\n\n- one\n  more\n- two\r\n");
    expect(items).toEqual(["one\nmore", "two"]);
  });
});

describe("parseIncidents — 작업 방식 메모", () => {
  const drafts = parseIncidents(WORK, read(WORK));

  it("'막힌 것' 줄만 뽑는다", () => {
    expect(drafts).toHaveLength(5);
    expect(drafts.every((d) => d.kind === "work_note_blocked")).toBe(true);
    expect(drafts.some((d) => d.quote.startsWith("잘 된 것"))).toBe(false);
    expect(drafts.some((d) => d.quote.startsWith("다음엔"))).toBe(false);
  });

  it("날짜는 괄호 → 출처 세션 파일명 순으로 정하고, 없으면 null", () => {
    expect(drafts[0]!.occurredOn).toBe("2026-11-03");
    expect(drafts[1]!.occurredOn).toBe("2026-11-12");
    expect(drafts[2]!.occurredOn).toBe("2026-11-20");
    expect(drafts[3]!.occurredOn).toBeNull();
  });

  it("이어지는 줄과 링크를 보존한다", () => {
    expect(drafts[1]!.quote).toContain("두 번째 줄");
    expect(drafts[1]!.links).toEqual([{ target: "raw/processed/2026/11/2026-11-12_codex_demo-build", alias: "demo 빌드 11-12" }]);
    expect(drafts[0]!.projectSlug).toBe("demo-app");
    expect(drafts[0]!.month).toBe("2026-11");
  });

  it("ID는 다시 파싱해도 같고, 같은 문장이 두 번 나와도 겹치지 않는다", () => {
    const again = parseIncidents(WORK, read(WORK));
    expect(again.map((d) => d.id)).toEqual(drafts.map((d) => d.id));
    expect(new Set(drafts.map((d) => d.id)).size).toBe(drafts.length);
  });

  it("'막힌 점'·'YYYY-MM-DD — 막힌 지점' 표기도 받는다", () => {
    const p = "projects/sample-cli/작업 방식 메모/2026-12.md";
    const d = parseIncidents(p, read(p));
    expect(d).toHaveLength(2);
    expect(d[0]!.occurredOn).toBe("2026-12-01");
    expect(d[1]!.occurredOn).toBe("2026-12-02");
    expect(d[1]!.quote).toContain("날짜가 앞에 붙은 형식");
  });
});

describe("parseIncidents — 해결된 이슈", () => {
  const drafts = parseIncidents(ISSUES, read(ISSUES));

  it("체크된 ISSUE 줄만 뽑고 번호·발견일을 읽는다", () => {
    expect(drafts.map((d) => d.issueId)).toEqual(["ISSUE-001", "ISSUE-002"]);
    expect(drafts[0]!.kind).toBe("resolved_issue");
    expect(drafts[0]!.occurredOn).toBe("2026-11-02");
    // 발견일이 없으면 출처 세션 파일명 날짜
    expect(drafts[1]!.occurredOn).toBe("2026-11-15");
    expect(drafts[0]!.quote.startsWith("ISSUE-001 ")).toBe(true);
  });
});

describe("parseIncidents — 그 밖의 파일", () => {
  it("결정 로그·위키에서는 아무것도 뽑지 않는다", () => {
    const p = "projects/demo-app/결정 로그/2026-11.md";
    expect(parseIncidents(p, read(p))).toEqual([]);
    expect(parseIncidents("wiki/index.md", read("wiki/index.md"))).toEqual([]);
  });
});
