/** Setup's program list, with the student's campus first (#74).
 *
 * Kept apart from the component so the rule can be tested without a DOM:
 * the campus's majors come first; minors and certificates as before, since
 * the Bulletin rarely says where they are offered; and majors offered
 * elsewhere are never hidden, only set aside, because a student who starts
 * at one campus and finishes at another needs them, and some majors' plans
 * name no campus at all.
 */
import type { ProgramIndexEntry } from "./catalogClient";

export interface ProgramGroups {
  /** Majors offered at the student's campus (or every listed major, with no campus). */
  here: ProgramIndexEntry[];
  /** Minors and certificates, unfiltered. */
  others: ProgramIndexEntry[];
  /** Majors whose plans are for other campuses, or name none. */
  elsewhere: ProgramIndexEntry[];
}

/** How many of each group to list without a search. */
const LIMIT = 30;

const offeredAt = (p: ProgramIndexEntry, campus: string) => (p.planCampuses ?? []).includes(campus);

export function programGroups(index: ProgramIndexEntry[], campus: string | null, query: string): ProgramGroups {
  const q = query.toLowerCase().trim();
  const hit = (p: ProgramIndexEntry) => !q || p.name.toLowerCase().includes(q) || p.slug.includes(q);
  // Majors with no suggested plan cannot become a flowchart, so they were
  // never listed, and are not now.
  const majors = index.filter((p) => p.type === "major" && p.hasPlans);
  const minorsAndCerts = [
    ...index.filter((p) => p.type === "minor"),
    ...index.filter((p) => p.type === "certificate"),
  ];

  if (!campus) {
    // As before the campus step: majors first, then minors and
    // certificates, thirty at most; nothing set aside.
    if (!q) return { here: majors.slice(0, LIMIT), others: [], elsewhere: [] };
    const all = [...majors, ...minorsAndCerts].filter(hit).slice(0, LIMIT);
    return { here: all.filter((p) => p.type === "major"), others: all.filter((p) => p.type !== "major"), elsewhere: [] };
  }

  const here = majors.filter((p) => offeredAt(p, campus) && hit(p));
  const elsewhere = majors.filter((p) => !offeredAt(p, campus) && hit(p));
  // Minors and certificates only when searched for: a campus's majors are
  // what a student picks first, and 344 minors would bury them.
  const others = q ? minorsAndCerts.filter(hit).slice(0, LIMIT) : [];
  return { here, others, elsewhere };
}
