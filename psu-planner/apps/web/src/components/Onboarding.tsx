/** Onboarding wizard: pick program(s) -> campus plan -> AP exams, chosen
 * from a list, which tick the classes they count for -> tick every class
 * from the major's track already passed or being taken now (works for
 * major-switchers), and search for any that is not listed -> an existing
 * schedule, optional -> connecting your own AI, optional -> generate. */
import { useEffect, useMemo, useRef, useState } from "react";
import { CAMPUSES, generatePlan, planIndexForCampus, RCL_SEQUENCE, type Catalog, type ProgramTemplate, type ReqSection } from "@psu-planner/engine";
import { programGroups } from "../data/campusPrograms";
import { parseProgramLink } from "../data/deepLink";
import { noteNewPlan } from "../data/planCount";
import { currentEdition, loadAuditIndex, loadCoverage, loadEditions, loadProgram, loadProgramsIndex, loadSubject, setCatalogEdition } from "../data/catalogClient";
import type { ProgramIndexEntry } from "../data/catalogClient";
import { extractCodesFromFile, extractCodesFromText } from "../data/importSchedule";
import { ApExamList, CourseSearchPicker, type ApChoice } from "./CreditPickers";
import { LegalModal } from "./LegalModal";
import { ConnectAiStep } from "./ConnectAiStep";
import { syncConfigured } from "../data/sync-config";
import { BuildOverlay, nextPaint, type BuildStage } from "./BuildOverlay";
import { usePlanner } from "../store";

/** Next term by calendar: Jan–Jul -> Fall same year; Aug–Dec -> Spring next year. */
function defaultStartTerm(): { term: "Fall" | "Spring"; year: number } {
  const now = new Date();
  const m = now.getMonth(); // 0-based
  return m <= 6 ? { term: "Fall", year: now.getFullYear() } : { term: "Spring", year: now.getFullYear() + 1 };
}

/** One checkbox in the "which have you already taken" list.
 *
 * `note` is set only when the entry is not the one the program's grid
 * names — a Scholar's RCL substitution. Said out loud because a student
 * looking for ENGL 15 and finding ENGL 137H deserves to know why, and
 * because a silent substitution is indistinguishable from a bug. */
export interface TrackEntry {
  code: string;
  alternatives: string[];
  note?: string;
}

/** The entry as this particular student actually took it.
 *
 * TWO DIFFERENT KINDS OF HONORS SUBSTITUTION, and they are offered
 * differently on purpose.
 *
 * The RCL pair is a REPLACEMENT. A first-year Scholar takes ENGL 137H
 * and CAS 138T in place of ENGL 15 and CAS 100 — the honors college
 * requires exactly that sequence, in the first two semesters — so there
 * is no version of their first year that contains the standard pair. The
 * checklist shows what they took. The original stays on as an
 * alternative anyway, for the student who switched into Schreyer after
 * already passing it.
 *
 * An H twin is an OFFER. Whether a Scholar took MATH 140 or MATH 140H
 * depends on what fitted their schedule, and only they know. The
 * optimizer will upgrade courses later if their honors credits fall
 * short, but that is a forecast about the future, not a claim about the
 * past. So the twin appears as a second chip beside the plain course and
 * the student says which one they sat. Assuming it would be inventing a
 * transcript.
 *
 * Both are no-ops for a student who is not a Scholar. */
export function forScholar(
  entry: TrackEntry,
  honors: 1 | 2 | 3 | null,
  catalog: Catalog | null,
): TrackEntry {
  if (!honors) return entry;

  if (honors === 1) {
    for (const r of RCL_SEQUENCE) {
      if (!r.requirement.test(entry.code)) continue;
      return {
        code: r.honors[0],
        // The code the grid named, plus the cross-listing. Either is the
        // same course and either should tick the box.
        alternatives: [...r.honors.slice(1), entry.code, ...entry.alternatives],
        note: `Schreyer: you take this instead of ${entry.code}`,
      };
    }
  }

  // The twin has to be in the bulletin. Offering a chip for a course that
  // does not exist would be the fabricated-course failure in miniature,
  // so an unloaded catalog offers nothing rather than guessing.
  const twin = catalog?.[`${entry.code}H`] ? `${entry.code}H` : null;
  return twin && !entry.alternatives.includes(twin)
    ? { ...entry, alternatives: [...entry.alternatives, twin] }
    : entry;
}

interface PipelineProgram {
  slug: string;
  name: string;
  type: string;
  requirementSections: ReqSection[];
  suggestedPlans: {
    campusLabel: string;
    semesters: ProgramTemplate["semesters"];
  }[];
}

export function Onboarding() {
  const setPlan = usePlanner((s) => s.setPlan);
  const [index, setIndex] = useState<ProgramIndexEntry[] | null>(null);
  /** The bulletin editions this build ships, newest last. */
  const [editions, setEditions] = useState<{ editions: string[]; latest: string } | null>(null);
  /** Which one governs this student. "older" means they started before the
   * oldest bulletin we have, which we cannot serve and must say so. */
  const [edition, setEdition] = useState<string>("");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<ProgramIndexEntry[]>([]);
  const [loaded, setLoaded] = useState<PipelineProgram[]>([]);
  const [campusChoice, setCampusChoice] = useState<Record<string, number>>({});
  /** The student's campus (#74), or null for "I'm not sure yet". Not saved
   * on the plan: it orders setup's list and picks a major's campus plan. */
  const [campus, setCampus] = useState<string | null>(null);
  // Read by async loads, so a campus changed mid-load is the one they use.
  const campusNow = useRef<string | null>(null);
  campusNow.current = campus;
  const [showElsewhere, setShowElsewhere] = useState(false);
  /** Majors whose campus plan the student chose by hand: a campus change
   * leaves those alone. */
  const planByHand = useRef(new Set<string>());
  const [startTerm, setStartTerm] = useState<"Fall" | "Spring">(defaultStartTerm().term);
  const [startYear, setStartYear] = useState(defaultStartTerm().year);
  const [completed, setCompleted] = useState<Set<string>>(new Set());
  const [extraCredits, setExtraCredits] = useState<{ code: string; source: string }[]>([]);
  /** The AP exams chosen in step 5. What they are worth is in
   * `extraCredits`, under a source that starts "AP ". */
  const [apChoices, setApChoices] = useState<ApChoice[]>([]);
  /** What gave a Course without the student ticking it: an AP exam, or a
   * course they searched for. `undefined` where nothing did. */
  const creditedBy = (code: string): string | undefined => {
    const source = extraCredits.find((x) => x.code === code)?.source;
    return source === undefined ? undefined : source === "search" ? "added below" : source;
  };
  /** Ticked: by the student, or for them. */
  const done = (code: string): boolean => completed.has(code) || creditedBy(code) !== undefined;
  const [imported, setImported] = useState<string[]>([]);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  /** Which part of the build is running, for the overlay. `null` means not
   * building. Separate from `busy` because `busy` only ever says "something
   * is happening"; this says what, which is the difference between a wait
   * that feels stalled and one that feels like progress. */
  const [stage, setStage] = useState<BuildStage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [legal, setLegal] = useState(false);
  /** Schreyer Honors College admit cohort (null = not a Scholar). */
  const [honors, setHonors] = useState<1 | 2 | 3 | null>(null);
  /** Every course in the edition, slim — but ONLY once a student says they
   * are a Scholar.
   *
   * It is 2.1 MB, and #24 is about not spending that before a student can
   * do anything. The one thing it is needed for here is knowing whether
   * MATH 140H exists before offering it as a chip, which matters to the
   * ~5% of students in Schreyer and to nobody else. So the cost lands
   * after they have told us, and the chips appear when it arrives. */
  const [honorsCatalog, setHonorsCatalog] = useState<Catalog | null>(null);
  /** Programs named in `?programs=` that the catalog does not have. Shown
   * rather than dropped: a student told "here is your plan" is owed the fact
   * that one of the three credentials they were promised is missing. */
  const [linkMissing, setLinkMissing] = useState<string[]>([]);
  /** Applied once. Re-running it would fight the student every time they
   * changed the selection it seeded. */
  const linkApplied = useRef(false);

  useEffect(() => {
    loadEditions()
      .then((e) => {
        setEditions(e);
        // Newest by default: it is right for most students and makes the
        // common path a question nobody has to answer.
        setEdition((cur) => cur || e.latest);
      })
      .catch(() => setError("Could not load the bulletin editions — is the catalog data deployed?"));
  }, []);

  // Fetched once, and only for a Scholar. A failure is swallowed on
  // purpose: the H-twin chips are a convenience, the RCL substitution
  // above does not need the catalog, and a student who cannot reach a
  // 2.1 MB index should still be able to finish onboarding.
  useEffect(() => {
    if (!honors || honorsCatalog) return;
    let live = true;
    void loadAuditIndex()
      .then((c) => { if (live) setHonorsCatalog(c); })
      .catch(() => {});
    return () => { live = false; };
  }, [honors, honorsCatalog]);

  /** The edition actually served. A student who started before our oldest
   * bulletin gets the closest one we have, and is told so. */
  const servedEdition = edition === "older" ? (editions?.editions[0] ?? "") : edition;

  useEffect(() => {
    if (!servedEdition) return;
    // Point the catalog at the chosen edition BEFORE anything reads a program.
    // The index, the templates and the course files are all edition-scoped, so
    // loading them first and pinning afterwards is what produces a plan built
    // from one bulletin and labelled with another.
    setCatalogEdition(servedEdition);
    setIndex(null);
    // Programs do not carry stable slugs across editions, so a selection made
    // against one bulletin cannot be carried into another.
    setPicked([]);
    setLoaded([]);
    setCampusChoice({});
    // And neither can anything DERIVED from the previous edition's data.
    // `completed` holds courses ticked off the old edition's template: the
    // checkboxes disappear with the template, so those codes become invisible
    // and un-untickable while still being fed to generatePlan as satisfying
    // the NEW edition's requirements. `extraCredits` comes from that
    // edition's AP table, and awards change between bulletins.
    //
    // `imported` is deliberately kept: those codes came from the student's own
    // uploaded schedule, not from our catalog, and are re-matched at generate.
    setCompleted(new Set());
    setExtraCredits([]);
    setApChoices([]);
    loadProgramsIndex()
      .then((idx) => {
        setIndex(idx);
        void applyProgramLink(idx);
      })
      .catch(() => setError("Could not load the program index — is the catalog data deployed?"));
  }, [servedEdition]);

  /** Pre-select the programs an assistant chose.
   *
   * The handoff from Discovery: the student's own AI picks the credentials,
   * and the planner generates the actual four-year plan from the published
   * suggested-plan grids. The model never writes a term — it chooses what to
   * feed the generator, and the generator is the same deterministic code
   * this screen has always run.
   *
   * Slugs are checked against the index before anything is fetched, because
   * a program a model invented is exactly what must not become a request. */
  async function applyProgramLink(idx: ProgramIndexEntry[]): Promise<void> {
    if (linkApplied.current) return;
    const req = parseProgramLink(window.location.search, new Set(idx.map((p) => p.slug)));
    if (!req) return;
    linkApplied.current = true;
    setLinkMissing(req.unknown);

    const bySlug = new Map(idx.map((p) => [p.slug, p]));
    const chosen = req.slugs.map((x) => bySlug.get(x)).filter((p): p is ProgramIndexEntry => !!p);
    if (!chosen.length) return;

    // The FULL program files, not just the index entries. `picked` is the
    // selection; `loaded` is what generatePlan actually reads, and it holds
    // the suggested-plan grids. Setting only `picked` left the generator with
    // no templates and onboarding reporting that none of the chosen programs
    // has a plan -- which was true of what it had been handed, and nothing to
    // do with the programs themselves.
    const progs = await Promise.all(
      chosen.map((p) =>
        loadProgram<PipelineProgram>(
          p.type === "minor" ? "minors" : p.type === "certificate" ? "certificates" : "majors",
          p.slug,
        ).catch(() => null),
      ),
    );
    const ok = chosen.filter((_, i) => progs[i]);
    const failed = chosen.filter((_, i) => !progs[i]);
    if (failed.length) setLinkMissing((cur) => [...cur, ...failed.map((p) => p.slug)]);
    if (!ok.length) return;
    setPicked(ok);
    const got = progs.filter((x): x is PipelineProgram => !!x);
    setLoaded(got);
    setCampusChoice(Object.fromEntries(got.map((x) => [x.slug, planFor(x, campusNow.current)])));
  }

  const searching = query.trim().length > 0;
  const elsewhereOpen = showElsewhere || searching;
  const groups = useMemo(
    () => (index ? programGroups(index, campus, query) : { here: [], others: [], elsewhere: [] }),
    [index, campus, query],
  );

  /** A major's campus plan, for the student's campus where it has one. */
  const planFor = (prog: PipelineProgram, where: string | null): number => {
    const labels = (prog.suggestedPlans ?? []).map((sp) => sp.campusLabel ?? "");
    return (where ? planIndexForCampus(labels, where) : null) ?? 0;
  };
  // A campus chosen or changed after a major was picked moves its plan too,
  // unless the student chose that plan by hand.
  useEffect(() => {
    if (!loaded.length) return;
    setCampusChoice((cur) => Object.fromEntries(
      loaded.map((p) => [p.slug, planByHand.current.has(p.slug) ? (cur[p.slug] ?? 0) : planFor(p, campus)]),
    ));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campus]);

  const progButton = (p: ProgramIndexEntry) => (
    <button
      key={p.slug}
      className={`prog-item${picked.some((x) => x.slug === p.slug) ? " picked" : ""}`}
      onClick={() => togglePick(p)}
    >
      {p.name}
      <span className="meta">
        {p.type}{p.college ? ` · ${p.college}` : ""}{p.campuses.length ? ` · ${p.campuses.slice(0, 3).join(", ")}${p.campuses.length > 3 ? "…" : ""}` : ""}
      </span>
    </button>
  );

  const togglePick = async (p: ProgramIndexEntry) => {
    setError(null);
    if (picked.some((x) => x.slug === p.slug)) {
      setPicked(picked.filter((x) => x.slug !== p.slug));
      setLoaded(loaded.filter((x) => x.slug !== p.slug));
      return;
    }
    setPicked([...picked, p]);
    try {
      const prog = await loadProgram<PipelineProgram>(
        p.type === "minor" ? "minors" : p.type === "certificate" ? "certificates" : "majors",
        p.slug,
      );
      setLoaded((cur) => [...cur, prog]);
      setCampusChoice((cur) => ({ ...cur, [p.slug]: planFor(prog, campusNow.current) }));
    } catch {
      setError(`Could not load ${p.name}.`);
      setPicked((cur) => cur.filter((x) => x.slug !== p.slug));
    }
  };

  /** The full track: every course in the selected majors' suggested plans,
   * grouped by template term — the student checks off what they've taken,
   * which works even if those courses came from a different major.
   *
   * HONORS-AWARE, and that is why the Schreyer question is asked ABOVE this
   * step rather than below it. A Scholar admitted as a first-year does not
   * take ENGL 15 and CAS 100A; they take ENGL 137H and CAS 138T, which the
   * honors college requires in their first two semesters. The grid this is
   * built from lists the standard pair, so the checklist was offering them
   * two courses they had never taken and no way to record the two they
   * had. Then the plan scheduled requirements they had already met. */
  const track = useMemo(() => {
    const groups: { label: string; entries: TrackEntry[] }[] = [];
    const seen = new Set<string>();
    for (const prog of loaded) {
      const plan = (prog.suggestedPlans ?? [])[campusChoice[prog.slug] ?? 0];
      if (!plan) continue;
      plan.semesters.forEach((sem, si) => {
        const entries: TrackEntry[] = [];
        for (const e of sem.entries) {
          if (e.type === "course" && e.code && !seen.has(e.code)) {
            // KEYED ON THE GRID'S CODE even when the entry is rewritten
            // below, so a substituted course is still de-duplicated against
            // the requirement it stands for.
            seen.add(e.code);
            entries.push(forScholar({ code: e.code, alternatives: e.alternatives ?? [] }, honors, honorsCatalog));
          }
        }
        if (!entries.length) return;
        const label = loaded.length > 1 ? `${prog.name.split(",")[0]} · ${sem.label}` : sem.label;
        groups.push({ label: label || `Term ${si + 1}`, entries });
      });
    }
    return groups;
  }, [loaded, campusChoice, honors, honorsCatalog]);

  /** How many columns the overlay should draw. `track` is the selected
   * programs' own suggested terms, so this is the real shape of the chart
   * being built rather than a decorative count -- capped because the
   * overlay is a card, not the chart itself. Eight when nothing is picked
   * yet, which is the length of a standard degree. */
  const termEstimate = Math.min(10, Math.max(4, track.length || 8));

  const generate = async () => {
    setBusy(true);
    setStage("reading");
    setError(null);
    // THE POINT OF THIS AWAIT. Everything below runs on the main thread --
    // reading subject files, generating the plan, then optimizing it -- and
    // React has not painted the overlay yet when the click handler is
    // entered. Without yielding first, the state updates above and the work
    // below land in the same frame: the page freezes with the old screen
    // still on it, and the student's click appears to have done nothing for
    // several seconds. Two frames, because one only gets us to the render,
    // not past the paint. ~32ms, against a multi-second build.
    await nextPaint();
    try {
      // Programs with a plan grid contribute terms; minors/certificates
      // without one still contribute their requirements (overlap-checked
      // against the majors, shortfall becomes labeled slots).
      const templates: ProgramTemplate[] = loaded.map((p) => {
        const plan = (p.suggestedPlans ?? [])[campusChoice[p.slug] ?? 0];
        return {
          slug: p.slug,
          name: p.name,
          campusLabel: plan?.campusLabel ?? "",
          semesters: plan?.semesters ?? [],
          requirements: p.requirementSections ?? [],
        };
      });
      if (!templates.some((t) => t.semesters.length > 0)) {
        setError("None of the selected programs has a suggested academic plan — pick at least one major.");
        setBusy(false);
        setStage(null);
        return;
      }
      const allCompleted = [...new Set([...completed, ...extraCredits.map((x) => x.code), ...imported])];
      // Gen-ed tags for the completed set (so a done GHW course consumes a
      // GHW slot) — load just the subjects those codes live in.
      const genEdTags: Record<string, string[]> = {};
      const prefixes = new Set(allCompleted.map((c) => c.split(" ")[0]));
      for (const p of prefixes) {
        for (const c of await loadSubject(p)) {
          if (allCompleted.includes(c.code) && c.genEd.length) genEdTags[c.code] = c.genEd;
        }
      }
      setStage("planning");
      await nextPaint();
      const plan = generatePlan(templates, {
        startTerm: { term: startTerm, year: startYear },
        completedCourses: allCompleted,
        genEdTags,
        coveredBy: await loadCoverage(),
      }, `plan-${Date.now()}`);
      // Pin the bulletin edition this plan was generated against. Requirements
      // are governed by the edition in force when the student entered their
      // major, so the plan carries it rather than tracking whatever is newest
      // (docs/adr/0001-forward-only-catalog-editions.md).
      plan.edition = servedEdition || currentEdition() || (await loadEditions()).latest;
      // Schreyer scholars get honors-section upgrades + per-year credit audit
      // (applied by the store's plan pipeline).
      if (honors) plan.honors = { admit: honors };
      setStage("optimizing");
      await nextPaint();
      // New, for the count (#70): the first sight of this Plan is of one
      // that was just built, not of one that was already here.
      noteNewPlan(plan.id);
      await setPlan(plan, { repairOrdering: true, optimize: true });
      // No setStage(null) on success: setPlan swaps this whole screen out
      // for the chart, and clearing it first would flash the empty form.
    } catch (e) {
      setError(String(e));
      setBusy(false);
      setStage(null);
    }
  };

  return (
    <div className="onboard">
      <header className="onboard-hero">
        <div className="eyebrow">Unofficial · Penn State degree planner</div>
        <h1>Chart your degree<br />like a route map.</h1>
        <p className="lede">
          Every prerequisite is a connection, every term a stop. Pick your major, minor, or certificate and
          LionsDegree plots a valid, optimized path to graduation. Always confirm with your adviser and the{" "}
          <a href="https://bulletins.psu.edu" target="_blank" rel="noreferrer">University Bulletin</a> — this tool
          is <strong>not affiliated with or endorsed by Penn State</strong>.
        </p>
        <svg className="route-hero" viewBox="0 0 680 140" role="img" aria-label="Two course routes converging into one degree plan">
          <path className="route-line rl-a" d="M24 52 H656" />
          <path className="route-line rl-b" d="M24 96 H300 C356 96 356 52 412 52 H656" />
          <circle className="route-stop s1" cx="24" cy="52" r="7" />
          <circle className="route-stop s2" cx="24" cy="96" r="7" />
          <circle className="route-stop s3" cx="200" cy="52" r="7" />
          <circle className="route-stop s4" cx="300" cy="96" r="7" />
          <circle className="route-stop s5" cx="412" cy="52" r="7" />
          <circle className="route-stop s6" cx="600" cy="52" r="7" />
        </svg>
      </header>

      <div className="step">
        <h3>1 · Which bulletin governs you?</h3>
        <p className="step-help">
          Penn State fixes your requirements to the bulletin in force when you
          entered your major, not to the current one. If you started this year,
          the default is right.
        </p>
        <label className="ed-pick">
          <span>Bulletin edition</span>
          <select
            value={edition}
            onChange={(e) => setEdition(e.target.value)}
            disabled={!editions}
          >
            {(editions?.editions ?? []).map((e) => (
              <option key={e} value={e}>
                {e}{e === editions?.latest ? " (current)" : ""}
              </option>
            ))}
            <option value="older">Earlier than {editions?.editions[0] ?? ""}</option>
          </select>
        </label>
        {/* The region is always present so the content changing inside it is
            what gets announced; inserting the element and its text at the same
            moment often announces nothing. */}
        <p className="ed-warn" role="status" hidden={edition !== "older"}>
          {edition === "older" && (
            <>
            We do not have bulletins that far back, so this plan is built from{" "}
              <strong>{editions?.editions[0] ?? ""}</strong>, the oldest we
              publish. Some of your requirements will differ. Check the ones
              that matter with your adviser.
            </>
          )}
        </p>
      </div>

      <div className="step">
        <h3>2 · Your campus</h3>
        <label className="campus-pick">
          <span>Where will you take most of your classes?</span>
          <select value={campus ?? ""} onChange={(e) => { setCampus(e.target.value || null); setShowElsewhere(false); }}>
            <option value="">I'm not sure yet</option>
            {CAMPUSES.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <p className="desc" style={{ margin: "6px 0 0", color: "var(--muted)", fontSize: 12.5 }}>
          Your campus's majors are listed first. Starting here and finishing at another campus? Those majors are
          still there, under "Majors at other campuses".
        </p>
      </div>

      <div className="step">
        <h3>3 · Your major(s) and minor(s)</h3>
        <input
          className="search-field"
          placeholder="Search majors and minors — e.g. Computer Science"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ width: "100%" }}
        />
        {/* ABOVE THE LIST, not at its foot: a campus has 130-170 majors, and
            a line under them all is a line nobody scrolls to (#74 review).
            A search opens it, so typing a major's name always finds it. */}
        {campus && groups.elsewhere.length > 0 && (
          <button
            type="button"
            className="prog-elsewhere"
            aria-expanded={elsewhereOpen}
            aria-controls="prog-elsewhere-list"
            onClick={() => setShowElsewhere(!showElsewhere)}
            disabled={searching}
          >
            <span aria-hidden="true">{elsewhereOpen ? "▾" : "▸"}</span> Majors at other campuses ({groups.elsewhere.length})
          </button>
        )}
        <div className="prog-list">
          {!index && !error && <div style={{ color: "var(--muted)" }}>Loading programs…</div>}
          {index && campus && !groups.here.length && !groups.others.length && (
            <div style={{ color: "var(--muted)" }}>No majors at {CAMPUSES.find((c) => c.id === campus)?.name} match that.</div>
          )}
          {[...groups.here, ...groups.others].map(progButton)}
        </div>
        {campus && elsewhereOpen && groups.elsewhere.length > 0 && (
          <div className="prog-list" id="prog-elsewhere-list" aria-label="Majors at other campuses" role="group">
            {groups.elsewhere.map(progButton)}
          </div>
        )}
        {picked.length > 0 && (
          <p style={{ fontSize: 12.5, color: "var(--muted)" }}>Selected: {picked.map((p) => p.name).join(" + ")}</p>
        )}
      </div>

      {loaded.some((p) => (p.suggestedPlans ?? []).length > 1) && (
        <div className="step">
          <h3>4 · Campus plan</h3>
          {loaded.filter((p) => (p.suggestedPlans ?? []).length > 1).map((p) => (
            <div key={p.slug} style={{ marginBottom: 8 }}>
              <div style={{ fontSize: 12.5, marginBottom: 4 }}>{p.name}</div>
              <select
                aria-label={`Campus plan for ${p.name}`}
                value={campusChoice[p.slug] ?? 0}
                onChange={(e) => {
                  planByHand.current.add(p.slug);
                  setCampusChoice({ ...campusChoice, [p.slug]: Number(e.target.value) });
                }}
              >
                {p.suggestedPlans.map((sp, i) => (
                  <option key={i} value={i}>{sp.campusLabel || `Plan ${i + 1}`}</option>
                ))}
              </select>
              {campus && planIndexForCampus(p.suggestedPlans.map((sp) => sp.campusLabel ?? ""), campus) === null && (
                <p className="desc" style={{ margin: "4px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
                  The Bulletin has no plan for {CAMPUSES.find((c) => c.id === campus)?.name}; showing its first plan. Choose another if it fits better.
                </p>
              )}
            </div>
          ))}
        </div>
      )}

      {/* ABOVE THE CHECKLIST, because it decides what the checklist should
          say. This used to be step 7, three steps BELOW the courses it
          governs: a Schreyer first-year was shown ENGL 15 and CAS 100A —
          two courses they never took, with no way to record the ENGL 137H
          and CAS 138T they did — and only afterwards asked whether they
          were a Scholar at all. The plan then scheduled requirements they
          had already met. */}
      <div className="step">
        <h3>5 · Schreyer Honors College (optional)</h3>
        <p style={{ fontSize: 12.5, color: "var(--muted)", margin: "0 0 8px" }}>
          Scholars take the honors Rhetoric &amp; Civic Life sequence instead of ENGL 15 and CAS 100, and get
          honors sections scheduled automatically so the per-year honors-credit requirement is met. Asked
          before the course list below, because it changes what that list should show you.
        </p>
        <div className="grid">
          {([
            [null, "Not in Schreyer"],
            [1, "Admitted as a first-year (21 cr yrs 1–2 + 14 cr yrs 3–4)"],
            [2, "Gateway: second-year admit (9 cr yr 2 + 14 cr yrs 3–4)"],
            [3, "Gateway: third-year admit (14 cr yrs 3–4)"],
          ] as const).map(([val, label]) => (
            <label className="check" key={String(val)} style={honors === val ? { outline: "2px solid var(--blue)" } : undefined}>
              <input
                type="radio"
                name="schreyer"
                checked={honors === val}
                onChange={() => setHonors(val)}
                style={{ marginRight: 6 }}
              />
              {label}
            </label>
          ))}
        </div>
      </div>

      {/* AP FIRST, THEN THE CLASSES (the owner, 2026-11-16). An exam is
          something a student knows they took; which Penn State course it
          stands for is something they should not have to work out. Chosen
          here, it ticks those courses in the list below, so by the time
          they are asked what they have taken, part of the answer is done. */}
      <div className="step">
        <h3>6 · AP exams</h3>
        <p className="step-help">
          Choose each AP exam you have taken, then your score. The Penn State courses it counts
          for are ticked for you in the next step. Skip this if you took none.
        </p>
        <ApExamList
          key={servedEdition}
          choices={apChoices}
          onChange={(choices, outcomes) => {
            setApChoices(choices);
            // Everything AP gave before goes, and what the choices now come
            // to takes its place: a score changed from 5 to 3 must take back
            // the course only the 5 earned.
            const fromAp = outcomes.flatMap((o) => o.courses.map((code) => ({ code, source: `AP ${o.exam}` })));
            setExtraCredits((cur) => {
              const others = cur.filter((x) => !x.source.startsWith("AP "));
              return [...others, ...fromAp.filter((x) => !others.some((y) => y.code === x.code))];
            });
          }}
        />
      </div>

      <div className="step">
        <h3>7 · Select the classes you have taken or are taking now</h3>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
          <label>Your next term{" "}
            <select value={startTerm} onChange={(e) => setStartTerm(e.target.value as "Fall" | "Spring")}>
              <option>Fall</option>
              <option>Spring</option>
            </select>
          </label>
          <input
            type="number"
            aria-label="Starting year"
            value={startYear}
            onChange={(e) => setStartYear(Number(e.target.value))}
            style={{ width: 90 }}
          />
        </div>
        {track.length === 0 && <p style={{ fontSize: 12.5, color: "var(--muted)" }}>Pick a major above to see its course track.</p>}
        {track.length > 0 && (
          <p className="step-help">
            Tick every class you have <b>already passed</b> and every class you are <b>taking this
            term</b>, whichever major you took it under. Classes your AP exams count for are
            ticked already. Anything you leave unticked stays on your schedule, and a term with
            every class ticked disappears.
          </p>
        )}
        {track.map((group) => {
          // A group is "all checked" when every entry is satisfied by its
          // default code OR any of its same-credit alternatives.
          const entryDone = (e: { code: string; alternatives: string[] }) =>
            done(e.code) || e.alternatives.some((a) => done(a));
          const allChecked = group.entries.every(entryDone);
          const toggle = (code: string, on: boolean) => {
            const next = new Set(completed);
            if (on) next.add(code);
            else next.delete(code);
            setCompleted(next);
          };
          return (
            <div key={group.label} style={{ marginBottom: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                {group.label}{" "}
                <button
                  style={{ fontSize: 10.5, padding: "1px 8px" }}
                  onClick={() => {
                    const next = new Set(completed);
                    for (const e of group.entries) {
                      if (allChecked) { next.delete(e.code); e.alternatives.forEach((a) => next.delete(a)); }
                      else if (!entryDone(e)) next.add(e.code);
                    }
                    setCompleted(next);
                  }}
                >
                  {allChecked ? "clear" : "all"}
                </button>
              </div>
              <div className="grid">
                {group.entries.map((e) => (
                  // WRAPS (#23). ACCTG 410 lists ten same-credit alternatives,
                  // and an inline-flex row that could not wrap laid them out
                  // 865px wide on a 412px phone. Chrome answers a horizontal
                  // overflow on a touch device by widening the layout viewport
                  // to the content and scaling the page down — the whole of
                  // onboarding then rendered at 907px, and "Build my flowchart"
                  // ended up 827px below the furthest a student could scroll.
                  // One un-wrappable row made the page impossible to use.
                  <span key={e.code} style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 4, minWidth: 0 }}>
                    <label className="check" title={creditedBy(e.code) ? `Ticked because of ${creditedBy(e.code)}` : e.note}>
                      <input
                        type="checkbox"
                        checked={done(e.code)}
                        // Ticked by an AP exam (or a course added below): it
                        // is unticked where it was given, not here, or the
                        // tick would come back the next time that changed.
                        disabled={!!creditedBy(e.code)}
                        onChange={(ev) => toggle(e.code, ev.target.checked)}
                      />
                      {e.code}
                    </label>
                    {creditedBy(e.code) && <span className="track-note">{creditedBy(e.code)}</span>}
                    {/* SAID, NOT JUST DONE. A student scanning for ENGL 15 and
                        finding ENGL 137H needs to know the list changed on
                        purpose — a silent substitution looks exactly like a
                        bug, and this one is a claim about what they took. */}
                    {e.note && <span className="track-note">{e.note}</span>}
                    {e.alternatives.map((alt) => (
                      <label className="check" key={alt} title={`same-credit alternative to ${e.code}`} style={{ borderStyle: "dashed" }}>
                        <input
                          type="checkbox"
                          checked={done(alt)}
                          disabled={!!creditedBy(alt)}
                          onChange={(ev) => toggle(alt, ev.target.checked)}
                        />
                        or {alt.replace(/^\S+ /, e.code.split(" ")[0] === alt.split(" ")[0] ? "" : alt.split(" ")[0] + " ")}
                      </label>
                    ))}
                  </span>
                ))}
              </div>
            </div>
          );
        })}
        <div className="step-more">
          <p className="step-help">
            <b>Taken a class that is not listed?</b> A transfer course, or one from another major.
            Search for it and it counts towards prerequisites, gen eds and electives.
          </p>
          <CourseSearchPicker key={servedEdition} onAdd={(code) => {
            setExtraCredits((cur) => (cur.some((x) => x.code === code) ? cur : [...cur, { code, source: "search" }]));
          }} />
          {extraCredits.some((x) => x.source === "search") && (
            <div className="grid" style={{ marginTop: 8 }}>
              {extraCredits.filter((x) => x.source === "search").map((x) => (
                <button
                  type="button"
                  className="check"
                  key={x.code}
                  aria-label={`Remove ${x.code}`}
                  title="Click to remove"
                  onClick={() => setExtraCredits(extraCredits.filter((y) => y.code !== x.code))}
                >
                  ✓ {x.code}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="step">
        <h3>8 · Already have a schedule? (optional)</h3>
        <div className="import-zone">
          Upload your existing plan or transcript export — Excel, CSV, or plain text. Every PSU course
          code found in it is marked as completed.
          <div style={{ marginTop: 10, display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx,.xls,.csv,.tsv,.txt"
              style={{ display: "none" }}
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                try {
                  const codes = await extractCodesFromFile(f);
                  setImported((cur) => [...new Set([...cur, ...codes])]);
                  if (!codes.length) setError("No course codes found in that file.");
                } catch { setError("Could not read that file."); }
                e.target.value = "";
              }}
            />
            <button onClick={() => fileRef.current?.click()}>Upload spreadsheet</button>
            <button onClick={() => setPasteOpen(!pasteOpen)}>{pasteOpen ? "Hide paste box" : "Paste text instead"}</button>
          </div>
        </div>
        {pasteOpen && (
          <div style={{ marginTop: 10 }}>
            <textarea
              rows={4}
              style={{ width: "100%" }}
              placeholder="Paste your schedule or transcript here…"
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
            />
            <button
              style={{ marginTop: 6 }}
              onClick={() => {
                const codes = extractCodesFromText(pasteText);
                setImported((cur) => [...new Set([...cur, ...codes])]);
                setPasteText("");
                if (!codes.length) setError("No course codes found in the pasted text.");
              }}
            >
              Extract courses from pasted text
            </button>
          </div>
        )}
        {imported.length > 0 && (
          <>
            <p style={{ fontSize: 12.5, color: "var(--muted)", margin: "12px 0 6px" }}>
              {imported.length} completed courses imported — click any that don't belong to remove them:
            </p>
            <div className="grid">
              {imported.map((code) => (
                <label className="check" key={code} onClick={() => setImported(imported.filter((c) => c !== code))} title="Click to remove">
                  ✓ {code}
                </label>
              ))}
            </div>
          </>
        )}
      </div>


      {/* Optional, and last: it needs a plan saved to an account, which
          comes after the button below. Not shown where there are no accounts. */}
      {syncConfigured && <ConnectAiStep number={9} />}

      {linkMissing.length > 0 && (
        /* An assistant named something the catalog does not have. Said out
           loud, because the alternative is a plan quietly missing one of the
           credentials the student was told they were getting. */
        <p className="link-missing" role="status">
          <strong>Not in the {servedEdition} bulletin:</strong>{" "}
          {linkMissing.join(", ")}. The rest {linkMissing.length === 1 ? "was" : "were"} selected
          below — check the list before you generate, and search for{" "}
          {linkMissing.length === 1 ? "it" : "them"} by name if you think the name is just different here.
        </p>
      )}
      {error && <p style={{ color: "var(--red)" }}>{error}</p>}
      <button className="primary" disabled={busy || picked.length === 0} onClick={generate} style={{ fontSize: 15, padding: "10px 22px" }}>
        {busy ? "Building your flowchart…" : "Build my flowchart →"}
      </button>
      <p style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 18 }}>
        <button style={{ border: "none", background: "none", padding: 0, textDecoration: "underline", color: "var(--muted)", fontWeight: 400 }} onClick={() => setLegal(true)}>
          Privacy · Terms · Accessibility
        </button>
      </p>
      {legal && <LegalModal onClose={() => setLegal(false)} />}
      {stage && <BuildOverlay stage={stage} terms={termEstimate} />}
    </div>
  );
}
