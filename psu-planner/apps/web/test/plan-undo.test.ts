/** Undo and Redo in the planner (#73), driven through the real store.
 *
 * Undo steps back through every change to the plan in view, one at a time;
 * each what-if tab has its own; an undo is an ordinary saved, synced write;
 * anything that replaces the plan wholesale starts history afresh. The
 * harness is the one plan-candidates.test.ts uses: a real Program, the real
 * catalog off disk, and sync replaced by a recorder.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_CANDIDATES, buildCatalog, buildItems, buildSchedule, candidatesOf, contentsOf, generatePlan, makeCandidate,
  type Candidate, type Course, type LegacyCandidate, type PlanContents, type PlanDoc, type ProgramTemplate,
} from "@psu-planner/engine";

const CATALOG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "public", "catalog");
const LATEST = (JSON.parse(fs.readFileSync(path.join(CATALOG_ROOT, "editions.json"), "utf-8")) as { latest: string }).latest;
const dir = path.join(CATALOG_ROOT, LATEST);
const read = (rel: string) => JSON.parse(fs.readFileSync(path.join(dir, rel), "utf-8"));
const subjects = read("subjects_index.json") as Record<string, string>;

// `persist` writes to localStorage on every plan change, and node has none.
// It is the mechanism under test for the round trip, so it is stubbed
// rather than mocked away.
const mem = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
  clear: () => mem.clear(),
  key: () => null,
  length: 0,
};

/** Every plan the store pushed, and how. The real `sync` module is
 * replaced because what this file needs to know is not whether Supabase
 * works — `plan-collision.test.ts` covers that — but that a Candidate
 * rides the ONE plan document rather than arriving as a second thing. */
const pushed: PlanDoc[] = [];
vi.mock("../src/data/sync", () => ({
  schedulePush: (p: PlanDoc) => void pushed.push(JSON.parse(JSON.stringify(p))),
  flushPush: async () => {},
  syncConfigured: false,
}));

vi.mock("../src/data/catalogClient", async () => {
  const nodeFs = await import("node:fs");
  const nodePath = await import("node:path");
  const { buildCatalog: build } = await import("@psu-planner/engine");
  const root = nodePath.resolve(process.cwd(), "public", "catalog");
  const latest = (JSON.parse(nodeFs.readFileSync(nodePath.join(root, "editions.json"), "utf-8")) as { latest: string }).latest;
  const base = nodePath.join(root, latest);
  const readFile = (rel: string) => JSON.parse(nodeFs.readFileSync(nodePath.join(base, rel), "utf-8"));
  const subjectIndex = readFile("subjects_index.json") as Record<string, string>;
  const index = readFile("programs_index.json") as { slug: string; type: "major" | "minor" | "certificate" }[];
  const DIR = { major: "majors", minor: "minors", certificate: "certificates" } as const;
  return {
    // At the catalog ROOT, not inside an edition — the index of which
    // editions exist cannot live inside one of them.
    loadEditions: async () => JSON.parse(nodeFs.readFileSync(nodePath.join(root, "editions.json"), "utf-8")),
    setCatalogEdition: () => {},
    currentEdition: () => latest,
    loadProgramsIndex: async () => index,
    loadProgramBySlug: async (slug: string) => {
      const e = index.find((p) => p.slug === slug);
      return e ? readFile(`programs/${DIR[e.type]}/${slug}.json`) : null;
    },
    loadCatalogFor: async (codes: string[]) => {
      let courses: unknown[] = [];
      for (const pf of new Set(codes.map((c) => c.split(" ")[0]))) {
        if (subjectIndex[pf]) courses = courses.concat(readFile(subjectIndex[pf]));
      }
      return build(courses as never);
    },
    loadCoverage: async () => ({}),
    loadFlowchartPatterns: async () => undefined,
    loadIug: async () => null,
  };
});

const { usePlanner, loadSavedPlan } = await import("../src/store");

const ESC = "engineering-engineering-science-bs";

function escTemplate(): ProgramTemplate {
  const p = read(`programs/majors/${ESC}.json`);
  const up = p.suggestedPlans.find((s: { campusLabel: string }) => /University Park/i.test(s.campusLabel)) ?? p.suggestedPlans[0];
  return { slug: p.slug, name: p.name, campusLabel: "", semesters: up.semesters, requirements: p.requirementSections };
}

const codesIn = (plan: PlanDoc) => plan.terms.flatMap((t) => t.items.flatMap((i) => ("code" in i ? [i.code] : [])));

const NOW = "2026-11-01T12:00:00.000Z";

/** The student's Plan, generated from a real Program, in the store. */
function seed(candidates: (Candidate | LegacyCandidate)[] = []): PlanDoc {
  const plan = generatePlan([escTemplate()], {
    startTerm: { term: "Fall", year: 2026 },
    completedCourses: ["MATH 140"],
  }, "undo");
  plan.rev = 9;
  plan.edition = LATEST;
  if (candidates.length) plan.candidates = candidates as Candidate[];
  let courses: Course[] = [];
  for (const pf of new Set(codesIn(plan).map((c) => c.split(" ")[0]))) {
    if (subjects[pf]) courses = courses.concat(read(subjects[pf]));
  }
  const catalog = buildCatalog(courses);
  const items = buildItems(plan, catalog);
  usePlanner.setState({
    plan, catalog, coverage: {}, items, sched: buildSchedule(plan, items, catalog),
    candidateId: null, home: null,
  });
  return plan;
}

/** The document as it was last saved to this device. */
const saved = () => loadSavedPlan()!;
/** The student's own Plan's contents, as saved: what a what-if must never change. */
const mine = (): PlanContents => contentsOf(saved());
/** A what-if's contents, as saved. */
const whatIf = (name: string): PlanContents => candidatesOf(saved()).find((c) => c.name === name)!.plan;
const state = () => usePlanner.getState();

/** A Course of the plan in view that is not done, and the Term it is in. */
function aCourse(): { code: string; id: string; term: number } {
  const it = state().items.find((i) => i.kind === "course" && i.code && !state().plan!.completed[i.code]);
  if (!it || !it.code) throw new Error("the plan in view has no course to move");
  return { code: it.code, id: it.id, term: state().sched[it.id] ?? 0 };
}

const MINOR = (read("programs_index.json") as { slug: string; type: string; name: string }[])
  .find((e) => e.type === "minor" && /^Mathematics/i.test(e.name))!.slug;


beforeEach(() => {
  mem.clear();
  pushed.length = 0;
  usePlanner.setState({ plan: null, catalog: {}, items: [], sched: {}, candidateId: null, home: null, repairNote: null });
  state().forgetUndo();
});

describe("undo and redo", () => {
  it("has nothing to undo on a plan just loaded", () => {
    seed();
    expect(state().undoable).toEqual({ undo: null, redo: null });
  });

  it("steps back one change at a time, and forward again", () => {
    seed();
    const start = contentsOf(state().plan!);
    const a = aCourse();
    state().removeItem(a.id);
    const afterOne = contentsOf(state().plan!);
    const b = aCourse();
    state().removeItem(b.id);
    expect(state().undoable.undo).not.toBeNull();

    expect(state().undo()).toMatch(/^Undid /);
    expect(contentsOf(state().plan!)).toEqual(afterOne);
    state().undo();
    expect(contentsOf(state().plan!)).toEqual(start);
    expect(state().undoable.undo).toBeNull();

    expect(state().redo()).toMatch(/^Redid /);
    expect(contentsOf(state().plan!)).toEqual(afterOne);
    state().redo();
    expect(state().undoable.redo).toBeNull();
  });

  it("saves and syncs an undo like any change, with a new revision", () => {
    seed();
    state().removeItem(aCourse().id);
    const rev = state().plan!.rev;
    const sent = pushed.length;
    state().undo();
    expect(state().plan!.rev).toBe(rev + 1);
    expect(saved().rev).toBe(rev + 1);
    expect(pushed.length).toBe(sent + 1);
  });

  it("clears Redo when a new change is made after an undo", () => {
    seed();
    state().removeItem(aCourse().id);
    state().undo();
    expect(state().undoable.redo).not.toBeNull();
    state().removeItem(aCourse().id);
    expect(state().undoable.redo).toBeNull();
  });

  it("names the change it will undo", async () => {
    seed();
    await state().optimizeNow();
    expect(state().undoable.undo).toBe("re-plan");
  });

  it("remembers the last 50 changes", () => {
    seed();
    for (let i = 0; i < 55; i++) state().mutatePlan((p) => { p.moves[`x${i}`] = 0; });
    let n = 0;
    while (state().undoable.undo) { state().undo(); n++; }
    expect(n).toBe(50);
  });

  it("gives each what-if its own undo, and never touches the plan from one", async () => {
    seed();
    state().removeItem(aCourse().id); // a change to the Plan
    const planNow = mine();
    await state().newCandidate();
    expect(state().undoable.undo, "a new what-if inherited the Plan's history").toBeNull();
    state().removeItem(aCourse().id); // a change to the what-if
    state().undo();
    expect(mine(), "undo in a what-if changed the Plan").toEqual(planNow);
    expect(state().undoable.undo).toBeNull();

    // Back on the Plan, its own history is still there.
    await state().showCandidate(null);
    expect(state().undoable.undo).not.toBeNull();
  });

  it("starts afresh when the plan is replaced wholesale", async () => {
    seed();
    state().removeItem(aCourse().id);
    await state().setPlan(structuredClone(state().plan!));
    expect(state().undoable).toEqual({ undo: null, redo: null });
  });

  it("forgets a what-if's history when it is kept or deleted", async () => {
    seed();
    await state().newCandidate();
    const id = state().candidateId!;
    state().removeItem(aCourse().id);
    await state().keepCandidate(id);
    expect(state().undoable, "keeping a what-if left history that would undo across the swap").toEqual({ undo: null, redo: null });
  });

  it("does not count panning, zooming, renaming a what-if or a write that changed nothing", async () => {
    seed();
    // Pan and zoom write the view on every tick of a slider (review of #73).
    for (let i = 0; i < 20; i++) state().mutatePlan((p) => { p.view = { x: i, y: i, k: 1 } as typeof p.view; });
    state().mutatePlan(() => {});
    expect(state().undoable.undo).toBeNull();
    await state().newCandidate();
    await state().showCandidate(null);
    state().renameCandidate(candidatesOf(saved())[0]!.id, "Summer plan");
    expect(state().undoable.undo, "undoing a rename would have done nothing").toBeNull();
  });

  it("undoes marking a course completed, and the re-plan that follows it, in one step", async () => {
    seed();
    const start = contentsOf(state().plan!);
    const { code } = aCourse();
    state().markCompleted(code, true);
    // The automatic re-plan runs on its own, a moment later.
    await vi.waitFor(() => expect(state().repairNote).toMatch(/Schedule updated|arranged cards/));
    expect(state().undoable.undo).toMatch(/^marking .* completed$/);
    state().undo();
    expect(contentsOf(state().plan!)).toEqual(start);
    expect(state().undoable.undo).toBeNull();
  });

  it("says so when there is nothing to undo or redo", () => {
    seed();
    expect(state().undo()).toMatch(/nothing to undo/i);
    expect(state().redo()).toMatch(/nothing to redo/i);
  });
});
