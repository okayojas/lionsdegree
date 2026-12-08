/** Deterministic degree audit: evaluate a program's requirement sections
 * against the student's pool of completed + planned courses. Single-use
 * within a program (a course fills one rule); each program audits against its
 * own pool copy, so major/minor double-counting is allowed. Unstructured and
 * note rules are surfaced as "manual" — never guessed. */
import { splitCode } from "./codes.js";
import { codeMatchesPool, poolHasMembership, resolveSlotPool, ruleForSlot, type ReqRule, type ReqSection } from "./requirements.js";
import type { Catalog, PlanDoc } from "./types.js";

export interface PoolCourse {
  code: string;
  credits: number;
  completed: boolean;
}

export type RuleStatus = "done" | "in-progress" | "todo" | "partial" | "manual";

export interface RuleResult {
  rule: ReqRule;
  status: RuleStatus;
  used: string[];
  creditsApplied: number;
  creditsNeeded: number | null;
  label: string;
  /** Courses in `used` that are here only because the student counted them
   * toward this requirement: not on its published list (#72). Callers mark
   * them so the student and their adviser can see which were the student's
   * call. Absent where there are none. */
  counted?: string[];
}

/** What every caller says about a course the student counted (#72). One
 * sentence, so the panel, the assistant and the connector say the same. */
export const COUNTED_NOTE = "You counted this. It's not on the Bulletin list; confirm with your adviser.";

/** A course the student counted toward a Slot, and that Slot's label. */
export interface CountedCourse {
  code: string;
  slotLabel: string;
}

/** The courses the student counted toward this program's Slots (#72): the
 * Slot is still filled and not removed, and the decision is recorded. */
export function countedCourses(plan: PlanDoc, programSlug: string): CountedCourse[] {
  const counted = plan.countedFills ?? {};
  const removed = plan.removed ?? {};
  const out: CountedCourse[] = [];
  for (const [slotId, c] of Object.entries(counted)) {
    const code = plan.slotFills[slotId];
    if (!code || removed[slotId] || c.program !== programSlug) continue;
    out.push({ code, slotLabel: c.label });
  }
  return out;
}

/** The rules a course can be counted toward: ones that take any of several
 * courses. A fixed course or "this or that" has nothing to be behind on. */
function takesCountedCourses(rule: ReqRule | null): boolean {
  return rule?.type === "selectCredits" || rule?.type === "chooseN";
}

/** Can a course be counted toward the Slot with this label (#72)? The
 * picker asks this before offering, so it never offers a count the audit
 * below would ignore. */
export function slotTakesCountedCourses(slotLabel: string, sections: ReqSection[]): boolean {
  return takesCountedCourses(ruleForSlot(slotLabel, sections));
}

/** Fill a Slot the ordinary way: with a course its list admits. Clears any
 * record that the student counted an earlier course there, so that record
 * can never vouch for a later fill. Every plain fill goes through here. */
export function fillSlot(plan: Pick<PlanDoc, "slotFills" | "countedFills">, slotId: string, code: string): void {
  plan.slotFills[slotId] = code;
  if (plan.countedFills?.[slotId]) {
    plan.countedFills = { ...plan.countedFills };
    delete plan.countedFills[slotId];
  }
}

/** Empty a Slot, taking any counted-course record with it. */
export function emptySlot(plan: Pick<PlanDoc, "slotFills" | "countedFills">, slotId: string): void {
  delete plan.slotFills[slotId];
  if (plan.countedFills?.[slotId]) {
    plan.countedFills = { ...plan.countedFills };
    delete plan.countedFills[slotId];
  }
}

/** Fill a Slot with a course NOT on its list, recording that the student
 * counted it toward the Slot's requirement in this program. */
export function countIntoSlot(
  plan: Pick<PlanDoc, "slotFills" | "countedFills">, slotId: string, code: string, program: string, label: string,
): void {
  plan.slotFills[slotId] = code;
  plan.countedFills = { ...(plan.countedFills ?? {}), [slotId]: { program, label } };
}

/** Does this rule's own list (or pattern, or Gen Ed domain) admit the course? */
function ruleAdmits(rule: ReqRule, code: string, catalog: Catalog): boolean {
  if (rule.type === "chooseN" || rule.type === "oneOf") return rule.options.includes(code);
  if (rule.type !== "selectCredits" || !rule.from) return false;
  if (rule.from.kind === "courses") return rule.from.courses.includes(code);
  if (rule.from.kind === "pattern") return matchesPattern(code, rule.from.subjects, rule.from.minLevel);
  if (rule.from.kind === "genEd") return catalog[code]?.genEd.includes(rule.from.domain) ?? false;
  return false;
}

export interface SectionResult {
  heading: string;
  kind: string;
  rules: RuleResult[];
  done: number;
  todo: number;
  manual: number;
}

export interface AuditResult {
  sections: SectionResult[];
  totals: { done: number; todo: number; manual: number };
}

/** Pool from the current plan + completed map. Planned-but-not-completed
 * courses count as "in progress" toward requirements. */
export function buildPool(plan: PlanDoc, catalog: Catalog): PoolCourse[] {
  const seen = new Set<string>();
  const pool: PoolCourse[] = [];
  const add = (code: string, completed: boolean) => {
    if (seen.has(code)) return;
    seen.add(code);
    const c = catalog[code];
    pool.push({ code: c?.code ?? code, credits: c?.creditsParsed?.min ?? 3, completed });
  };
  for (const code of Object.keys(plan.completed)) if (plan.completed[code]) add(code, true);
  const removed = plan.removed ?? {};
  plan.terms.forEach((t) => {
    for (const it of t.items) {
      if ("code" in it && !removed[it.code]) add(it.code, false);
      else if ("slot" in it && plan.slotFills[it.id] && !removed[it.id]) add(plan.slotFills[it.id], false);
    }
  });
  for (const a of plan.added) add(a.code, false);
  return pool;
}

function matchesPattern(code: string, subjects: string[], minLevel: number | null): boolean {
  const s = splitCode(code);
  if (!s || !subjects.includes(s.subject)) return false;
  return minLevel === null || parseInt(s.number, 10) >= minLevel;
}

export function auditProgram(
  sections: ReqSection[],
  pool: PoolCourse[],
  catalog: Catalog,
  coveredBy?: Record<string, string[]>,
  counted: CountedCourse[] = [],
): AuditResult {
  const available = new Map(pool.map((p) => [p.code, p]));
  const inPool = new Map(pool.map((p) => [p.code, p]));
  const consume = (code: string): PoolCourse | null => {
    const p = available.get(code);
    if (p) available.delete(code);
    return p ?? null;
  };
  /** Content coverage (MATH 251 covers MATH 250): non-consuming — one covering
   * course may satisfy several subsumed requirements. */
  const coverage = (code: string): PoolCourse | null => {
    for (const sup of coveredBy?.[code] ?? []) {
      const p = inPool.get(sup);
      if (p) return p;
    }
    return null;
  };
  const out: SectionResult[] = [];

  // Exact course rules first (across all sections), then choices, then credit
  // filters — so a course isn't eaten by a broad filter before its exact rule.
  const results = new Map<ReqRule, RuleResult>();
  const allRules = sections.flatMap((s) => s.rules);

  for (const rule of allRules) {
    if (rule.type !== "course") continue;
    let got = consume(rule.code);
    let viaCoverage = false;
    if (!got) {
      got = coverage(rule.code);
      viaCoverage = !!got;
    }
    results.set(rule, {
      rule,
      status: got ? (got.completed ? "done" : "in-progress") : "todo",
      used: got ? [viaCoverage ? `${got.code} (covers ${rule.code})` : got.code] : [],
      creditsApplied: got?.credits ?? 0,
      creditsNeeded: rule.credits,
      label: rule.code,
    });
  }
  // Courses the student counted toward a Slot go to the requirement behind
  // that Slot next: after exact courses, before choices and credit filters,
  // so a broad filter elsewhere cannot take them first (#72).
  const given = new Map<ReqRule, { course: PoolCourse; marked: boolean }[]>();
  for (const c of counted) {
    const rule = ruleForSlot(c.slotLabel, sections);
    if (!rule || !takesCountedCourses(rule)) continue;
    const got = consume(c.code);
    if (!got) continue;
    const list = given.get(rule) ?? [];
    // Marked unless the Slot's own Pool names it. The Pool, not the rule:
    // it also knows a list the Bulletin gives as sibling rows (#72 review).
    const pool = resolveSlotPool(c.slotLabel, sections);
    const listed = poolHasMembership(pool) && codeMatchesPool(got.code, pool);
    list.push({ course: got, marked: !listed && !ruleAdmits(rule, got.code, catalog) });
    given.set(rule, list);
  }
  const markedIn = (rule: ReqRule, used: PoolCourse[]): Pick<RuleResult, "counted"> => {
    const marked = (given.get(rule) ?? []).filter((g) => g.marked && used.includes(g.course)).map((g) => g.course.code);
    return marked.length ? { counted: marked } : {};
  };

  for (const rule of allRules) {
    if (rule.type !== "oneOf" && rule.type !== "chooseN") continue;
    const n = rule.type === "chooseN" ? rule.n : 1;
    const used: PoolCourse[] = (given.get(rule) ?? []).map((g) => g.course);
    for (const opt of rule.options) {
      if (used.length >= n) break;
      const got = consume(opt);
      if (got) used.push(got);
    }
    results.set(rule, {
      rule,
      status: used.length >= n ? (used.every((u) => u.completed) ? "done" : "in-progress") : used.length ? "partial" : "todo",
      used: used.map((u) => u.code),
      creditsApplied: used.reduce((s, u) => s + u.credits, 0),
      creditsNeeded: rule.credits,
      label: rule.type === "oneOf" ? rule.options.join(" or ") : `${rule.n} of: ${rule.options.slice(0, 4).join(", ")}${rule.options.length > 4 ? "…" : ""}`,
      ...markedIn(rule, used),
    });
  }
  for (const rule of allRules) {
    if (rule.type !== "selectCredits") continue;
    const need = rule.credits ?? 0;
    const used: PoolCourse[] = (given.get(rule) ?? []).map((g) => g.course);
    let got = used.reduce((s, u) => s + u.credits, 0);
    if (rule.from) {
      for (const code of [...available.keys()]) {
        if (got >= need) break;
        if (ruleAdmits(rule, code, catalog)) {
          const p = consume(code)!;
          used.push(p);
          got += p.credits;
        }
      }
    }
    results.set(rule, {
      rule,
      // A rule with no credit figure that the student counted a course
      // toward is met by that course; with no figure, "partial" means nothing.
      status: !rule.from && !used.length ? "manual" : (need > 0 ? got >= need : given.has(rule)) && used.length > 0 ? (used.every((u) => u.completed) ? "done" : "in-progress") : got > 0 ? "partial" : "todo",
      used: used.map((u) => u.code),
      creditsApplied: got,
      creditsNeeded: need || null,
      label: rule.commentRaw.slice(0, 90),
      ...markedIn(rule, used),
    });
  }
  for (const rule of allRules) {
    if (results.has(rule) || rule.type === "note") continue;
    results.set(rule, {
      rule,
      status: "manual",
      used: [],
      creditsApplied: 0,
      creditsNeeded: rule.type === "genEd" ? rule.credits : null,
      label: "commentRaw" in rule ? rule.commentRaw.slice(0, 90) : "",
    });
  }

  for (const s of sections) {
    const rr = s.rules.filter((r) => r.type !== "note").map((r) => results.get(r)!).filter(Boolean);
    out.push({
      heading: s.heading,
      kind: s.kind,
      rules: rr,
      done: rr.filter((r) => r.status === "done" || r.status === "in-progress").length,
      todo: rr.filter((r) => r.status === "todo" || r.status === "partial").length,
      manual: rr.filter((r) => r.status === "manual").length,
    });
  }
  return {
    sections: out,
    totals: {
      done: out.reduce((s, x) => s + x.done, 0),
      todo: out.reduce((s, x) => s + x.todo, 0),
      manual: out.reduce((s, x) => s + x.manual, 0),
    },
  };
}
