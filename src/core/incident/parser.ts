import { createHash } from "node:crypto";
import type { IncidentDraft, IncidentKind, IncidentLink } from "./types.js";

/**
 * 프로젝트 월별 기록 파일에서 막힘(Incident)을 뽑는다 (명세 5장 A, 0단계).
 *
 * 대상 파일 (볼트 루트 기준):
 *   projects/<slug>/작업 방식 메모/YYYY-MM[-N].md   → "막힌 것" 줄
 *   projects/<slug>/해결된 이슈/YYYY-MM[-N].md      → `- [x] ISSUE-NNN …` 줄
 * 그 밖의 파일은 빈 목록을 돌려준다. 원문은 바꾸지 않고 줄 그대로 인용한다.
 */

/** 파싱 규칙을 바꾸면 올린다. 저장된 값과 다르면 다음 처리에서 모든 출처 파일을 다시 읽는다. */
export const PARSER_VERSION = "1";

const SECTION_WORK_NOTE = "작업 방식 메모";
const SECTION_RESOLVED = "해결된 이슈";

const PATH_RE = /^projects\/([a-z0-9][a-z0-9-]*)\/([^/]+)\/(\d{4}-\d{2})(?:-(\d+))?\.md$/;
/** 머리말 앞에 `YYYY-MM-DD — `가 붙은 줄도 있다 */
const LEADING_DATE_RE = /^(\d{4}-\d{2}-\d{2})\s*[—-]+\s*/;
const BLOCKED_RE = /^(막힌 것|막힌 점|막힌 지점|막힘)\s*(?:\(([^)]*)\))?\s*[:：]\s*(.+)$/s;
const ISSUE_RE = /^\[[xX]\]\s+(ISSUE-\d+)\b\s*(.*)$/s;
const LINK_RE = /\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g;
const DATE_RE = /\d{4}-\d{2}-\d{2}/;
const SESSION_FILE_DATE_RE = /(?:^|\/)(\d{4}-\d{2}-\d{2})_/;
const FOUND_RE = /발견\s+(\d{4}-\d{2}-\d{2})/;

export interface MonthlyFileRef {
  projectSlug: string;
  section: string;
  month: string;
  part: number;
}

/** 경로가 프로젝트 월별 기록 파일이면 그 정보를, 아니면 null */
export function parseMonthlyPath(relPath: string): MonthlyFileRef | null {
  const m = PATH_RE.exec(relPath.normalize("NFC"));
  if (!m) return null;
  return { projectSlug: m[1]!, section: m[2]!, month: m[3]!, part: m[4] ? Number(m[4]) : 1 };
}

export function isIncidentSource(relPath: string): boolean {
  const ref = parseMonthlyPath(relPath);
  return ref !== null && (ref.section === SECTION_WORK_NOTE || ref.section === SECTION_RESOLVED);
}

/** frontmatter를 떼고, 맨 앞 열의 `- ` 항목을 이어지는 들여쓴 줄과 묶어 돌려준다. */
export function splitBullets(content: string): string[] {
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  if (lines[0] === "---") {
    i = 1;
    while (i < lines.length && lines[i] !== "---") i++;
    i++;
  }
  const items: string[] = [];
  let cur: string[] | null = null;
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith("- ")) {
      if (cur) items.push(cur.join("\n"));
      cur = [line.slice(2)];
    } else if (cur && /^\s+\S/.test(line)) {
      cur.push(line.trim());
    } else if (cur) {
      items.push(cur.join("\n"));
      cur = null;
    }
  }
  if (cur) items.push(cur.join("\n"));
  return items;
}

export function extractLinks(text: string): IncidentLink[] {
  const out: IncidentLink[] = [];
  for (const m of text.matchAll(LINK_RE)) {
    out.push({ target: m[1]!.trim(), alias: m[2] !== undefined ? m[2].trim() : null });
  }
  return out;
}

function dateFromLinks(links: IncidentLink[]): string | null {
  for (const l of links) {
    const m = SESSION_FILE_DATE_RE.exec(l.target);
    if (m) return m[1]!;
  }
  return null;
}

function makeId(sourcePath: string, kind: IncidentKind, quote: string, dup: number): string {
  const h = createHash("sha256").update(`${sourcePath}\n${kind}\n${quote}\n${dup}`, "utf8").digest("hex");
  return `inc_${h.slice(0, 20)}`;
}

export function parseIncidents(relPath: string, content: string): IncidentDraft[] {
  const ref = parseMonthlyPath(relPath);
  if (!ref) return [];
  const sourcePath = relPath.normalize("NFC");
  const drafts: IncidentDraft[] = [];
  const seen = new Map<string, number>();

  const push = (kind: IncidentKind, quote: string, occurredOn: string | null, issueId: string | null) => {
    const key = `${kind}\n${quote}`;
    const dup = seen.get(key) ?? 0;
    seen.set(key, dup + 1);
    drafts.push({
      id: makeId(sourcePath, kind, quote, dup),
      kind,
      projectSlug: ref.projectSlug,
      month: ref.month,
      occurredOn,
      issueId,
      quote,
      links: extractLinks(quote),
    });
  };

  for (const item of splitBullets(content)) {
    if (ref.section === SECTION_WORK_NOTE) {
      const lead = LEADING_DATE_RE.exec(item);
      const m = BLOCKED_RE.exec(lead ? item.slice(lead[0].length) : item);
      if (!m) continue;
      const paren = m[2] ?? "";
      const links = extractLinks(item);
      const occurredOn = DATE_RE.exec(paren)?.[0] ?? lead?.[1] ?? dateFromLinks(links);
      push("work_note_blocked", item, occurredOn, null);
    } else if (ref.section === SECTION_RESOLVED) {
      const m = ISSUE_RE.exec(item);
      if (!m) continue;
      const quote = item.replace(/^\[[xX]\]\s+/, "");
      const occurredOn = FOUND_RE.exec(item)?.[1] ?? dateFromLinks(extractLinks(item));
      push("resolved_issue", quote, occurredOn, m[1]!);
    }
  }
  return drafts;
}
