/** A course the student counts toward a Slot (#72).
 *
 * Department elective lists change faster than the Bulletin, so a student can
 * count a course that is not on a Slot's published list toward it. The
 * shared requirements check (the planner's panel, the in-app assistant and
 * the connector all call it) then counts the course toward the requirement
 * behind the Slot, and says which courses were the student's call.
 */
import { describe, it, expect } from "vitest";
import { auditProgram, countedCourses, ruleForSlot, type PlanDoc, type PoolCourse, type ReqSection } from "../src/index.js";

const SECTIONS: ReqSection[] = [
  {
    heading: "Prescribed Courses",
    kind: "prescribed",
    creditsRequired: 3,
    rules: [{ type: "course", code: "ME 300", credits: 3 }],
  },
  {
    heading: "Additional Courses",
    kind: "additional",
    creditsRequired: 3,
    rules: [{
      type: "selectCredits", credits: 3, commentRaw: "Select 3 credits of Technical Electives from the department list",
      from: { kind: "courses", courses: ["ME 410", "ME 420"] },
    }],
  },
  {
    heading: "Supporting Courses",
    kind: "supporting",
    creditsRequired: 6,
    rules: [{
      type: "selectCredits", credits: 6, commentRaw: "Select 6 credits of 400-level ME courses",
      from: { kind: "pattern", subjects: ["ME"], minLevel: 400 },
    }],
  },
];

const pool = (...codes: string[]): PoolCourse[] => codes.map((code) => ({ code, credits: 3, completed: false }));
const technical = SECTIONS[1]!.rules[0]!;
const supporting = SECTIONS[2]!.rules[0]!;
const resultFor = (audit: ReturnType<typeof auditProgram>, rule: unknown) =>
  audit.sections.flatMap((s) => s.rules).find((r) => r.rule === rule)!;

describe("the requirement behind a Slot", () => {
  it("is the rule its label names", () => {
    expect(ruleForSlot("Technical Electives", SECTIONS)).toBe(technical);
  });

  it("is nothing when no rule matches", () => {
    expect(ruleForSlot("Underwater Basket Weaving", SECTIONS)).toBeNull();
  });
});

describe("the requirements check, with a course the student counted", () => {
  it("counts an unlisted course toward the Slot's requirement and marks it", () => {
    const audit = auditProgram(SECTIONS, pool("ME 300", "ME 497"), {}, undefined, [
      { code: "ME 497", slotLabel: "Technical Electives" },
    ]);
    const r = resultFor(audit, technical);
    expect(r.status).toBe("in-progress");
    expect(r.used).toEqual(["ME 497"]);
    expect(r.counted).toEqual(["ME 497"]);
  });

  it("does not mark a counted course that is on the list after all", () => {
    const audit = auditProgram(SECTIONS, pool("ME 410"), {}, undefined, [
      { code: "ME 410", slotLabel: "Technical Electives" },
    ]);
    const r = resultFor(audit, technical);
    expect(r.used).toEqual(["ME 410"]);
    expect(r.counted ?? []).toEqual([]);
  });

  it("is not taken first by a broad filter elsewhere", () => {
    // ME 497 also matches "400-level ME"; the student said it is a technical
    // elective, so that is where it goes.
    const audit = auditProgram(SECTIONS, pool("ME 497"), {}, undefined, [
      { code: "ME 497", slotLabel: "Technical Electives" },
    ]);
    expect(resultFor(audit, technical).used).toEqual(["ME 497"]);
    expect(resultFor(audit, supporting).used).toEqual([]);
  });

  it("changes nothing when the Slot matches no requirement", () => {
    const without = auditProgram(SECTIONS, pool("ME 497"), {});
    const withIt = auditProgram(SECTIONS, pool("ME 497"), {}, undefined, [
      { code: "ME 497", slotLabel: "Underwater Basket Weaving" },
    ]);
    expect(withIt).toEqual(without);
  });

  it("does not mark a course on a list the Bulletin gives as sibling rows, and meets a rule with no credit figure", () => {
    // "Select from the following" with the courses as rows beside it: the
    // rule carries no list and no credits, the Slot's Pool does.
    const sections: ReqSection[] = [{
      heading: "Foundational Electives", kind: "additional", creditsRequired: null,
      rules: [
        { type: "selectCredits", credits: null, commentRaw: "Select a Foundational Elective from the following", from: null },
        { type: "course", code: "ESC 261", credits: 3 },
        { type: "course", code: "ESC 314", credits: 3 },
      ],
    }];
    const listed = auditProgram(sections, pool("ESC 314"), {}, undefined, [{ code: "ESC 314", slotLabel: "Foundational Elective" }]);
    const r1 = listed.sections[0]!.rules[0]!;
    expect(r1.counted ?? []).toEqual([]);

    const unlisted = auditProgram(sections, pool("ESC 497"), {}, undefined, [{ code: "ESC 497", slotLabel: "Foundational Elective" }]);
    const r2 = unlisted.sections[0]!.rules[0]!;
    expect(r2.counted).toEqual(["ESC 497"]);
    expect(r2.status, "a counted course left a rule with no credit figure partly met").toBe("in-progress");
  });

  it("changes nothing when the course is not in the plan's pool", () => {
    const audit = auditProgram(SECTIONS, pool(), {}, undefined, [{ code: "ME 497", slotLabel: "Technical Electives" }]);
    expect(resultFor(audit, technical).used).toEqual([]);
  });
});

function planWith(over: Partial<PlanDoc>): PlanDoc {
  return {
    id: "p", rev: 1, updatedAt: "", programs: ["me", "math-minor"],
    terms: [{ label: "Fall 2027", items: [
      { slot: "TE", id: "te-1", credits: 3, label: "Technical Electives", program: "me" },
      { slot: "EL", id: "el-1", credits: 3, label: "Electives", program: "math-minor" },
    ] }],
    completed: {}, moves: {}, slotFills: { "te-1": "ME 497" }, added: [],
    countedFills: { "te-1": { program: "me", label: "Technical Electives" } },
    ...over,
  } as PlanDoc;
}

describe("which courses the student counted", () => {
  it("are the filled Slots they counted, for that program only", () => {
    expect(countedCourses(planWith({}), "me")).toEqual([{ code: "ME 497", slotLabel: "Technical Electives" }]);
    expect(countedCourses(planWith({}), "math-minor")).toEqual([]);
  });

  it("go away when the Slot is emptied or removed", () => {
    expect(countedCourses(planWith({ slotFills: {} }), "me")).toEqual([]);
    expect(countedCourses(planWith({ removed: { "te-1": true } }), "me")).toEqual([]);
  });

  it("are none on a plan from before this existed", () => {
    expect(countedCourses(planWith({ countedFills: undefined }), "me")).toEqual([]);
  });
});
