/** Given a course the student looked up, show which OPEN requirement slots it
 * can fill — Gen Ed (category-matched), or Foundational/Technical Elective
 * (matched against the program's published list). If a requirement has no
 * published list, the course can still be placed but is labelled adviser-verify.
 *
 * A course that is NOT on a published list can still be counted toward it,
 * as a quieter second choice (#72): departments approve electives faster than
 * the Bulletin lists them. The requirements check then counts it and marks it. */
import { useEffect, useState } from "react";
import {
  GENED_BUCKETS, bucketAccepts, codeMatchesPool, poolHasMembership, resolveSlotPool, slotTakesCountedCourses,
  type Course, type ReqSection,
} from "@psu-planner/engine";
import { loadProgramBySlug } from "../data/catalogClient";
import { usePlanner } from "../store";

const GENED_KEYS = new Set(GENED_BUCKETS.map((b) => b.key));
type Row = { id: string; label: string; kind: "ge" | "approved" | "unverified" | "anyway"; program?: string };

/** What pressing a row does: fill the Slot, or count an unlisted course toward
 * it (which needs the Slot's program, to record which requirement it is). */
export type SlotFill = { slotId: string; label: string; countedForProgram?: string };

export function SlotFillPicker({ course, onFill }: { course: Course; onFill: (fill: SlotFill) => void }) {
  const { plan, items } = usePlanner();
  const [rows, setRows] = useState<Row[] | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      const open = items.filter((i) => i.kind === "slot");
      const out: Row[] = [];
      const cache = new Map<string, ReqSection[]>();
      for (const s of open) {
        if (s.slot && GENED_KEYS.has(s.slot)) {
          const bucket = GENED_BUCKETS.find((b) => b.key === s.slot);
          if (bucket && bucketAccepts(bucket, course)) out.push({ id: s.id, label: s.slotLabel ?? bucket.label, kind: "ge" });
        } else if (s.slot === "GE") {
          if (course.genEd.length) out.push({ id: s.id, label: s.slotLabel ?? "General Education", kind: "ge" });
        } else {
          // Elective slot: match against the program's published list, if any.
          let sections = s.slotProgram ? cache.get(s.slotProgram) : undefined;
          if (s.slotProgram && !cache.has(s.slotProgram)) {
            const prog = await loadProgramBySlug<{ requirementSections: ReqSection[] }>(s.slotProgram).catch(() => null);
            sections = prog?.requirementSections ?? [];
            cache.set(s.slotProgram, sections);
          }
          const pool = sections && s.slotLabel ? resolveSlotPool(s.slotLabel, sections) : null;
          if (poolHasMembership(pool)) {
            if (codeMatchesPool(course.code, pool)) out.push({ id: s.id, label: s.slotLabel ?? "Elective", kind: "approved" });
            // On a published list but not this course: the list may be behind
            // the department, so offer it as the student's own call.
            else if (s.slotProgram && s.slotLabel && sections && slotTakesCountedCourses(s.slotLabel, sections)) out.push({ id: s.id, label: s.slotLabel, kind: "anyway", program: s.slotProgram });
          } else {
            // No published list — allow the placement but flag it adviser-verify.
            out.push({ id: s.id, label: s.slotLabel ?? "Elective", kind: "unverified" });
          }
        }
      }
      if (alive) setRows(out);
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [course.code, plan?.rev]);

  if (!rows || !rows.length) return null;
  const anyway = rows.some((r) => r.kind === "anyway");
  return (
    <>
      <p className="desc" style={{ marginTop: 12, marginBottom: 4 }}><b>Fill an open requirement slot</b></p>
      <div className="row" style={{ marginTop: 0 }}>
        {rows.map((r) => (
          <button
            key={r.id}
            className={r.kind === "unverified" || r.kind === "anyway" ? undefined : "primary"}
            onClick={() => onFill({ slotId: r.id, label: r.label, countedForProgram: r.kind === "anyway" ? r.program : undefined })}
            title={
              r.kind === "unverified" ? "No published list for this requirement — confirm with your adviser that it counts"
              : r.kind === "anyway" ? "Not on this requirement's list in the Bulletin — count it only if your department approved it"
              : r.kind === "approved" ? "On this requirement's approved list"
              : "Qualifies for this Gen Ed category"
            }
          >
            {r.kind === "unverified" ? `Use for ${r.label} · verify w/ adviser`
              : r.kind === "anyway" ? `Count toward ${r.label} anyway`
              : `Fill ${r.label}`}
          </button>
        ))}
      </div>
      {anyway && (
        <p className="desc counted-why">
          Not on the Bulletin's list for that requirement. Departments approve new electives before the Bulletin
          catches up, so you can count it yourself. Your requirements will mark it; confirm it with your adviser.
        </p>
      )}
    </>
  );
}
