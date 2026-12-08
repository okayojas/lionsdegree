/** Penn State's campuses, and which ones a suggested plan is for (#74).
 *
 * The Bulletin names a suggested plan's campus in prose: "… at Abington
 * Campus", "University Park Campus and World Campus", "Commonwealth
 * Campuses (except Altoona)", "All Campuses", a list of several. Setup asks
 * for the student's campus first and lists that campus's majors first, so
 * that prose is read once, here, into campus ids.
 *
 * A label this cannot read covers no campus. Never a guess: a major whose
 * plans cover nothing is still listed, under "Majors at other campuses".
 */

export interface Campus {
  id: string;
  name: string;
  /** A Commonwealth campus: what "Commonwealth Campuses" means. */
  commonwealth: boolean;
  /** Other spellings the Bulletin uses for it. */
  aliases?: string[];
}

export const CAMPUSES: readonly Campus[] = [
  { id: "university-park", name: "University Park", commonwealth: false },
  { id: "world", name: "World Campus", commonwealth: false },
  { id: "abington", name: "Abington", commonwealth: true },
  { id: "altoona", name: "Altoona", commonwealth: true },
  { id: "beaver", name: "Beaver", commonwealth: true },
  { id: "berks", name: "Berks", commonwealth: true },
  { id: "brandywine", name: "Brandywine", commonwealth: true },
  { id: "dubois", name: "DuBois", commonwealth: true },
  { id: "erie", name: "Erie", commonwealth: true, aliases: ["Behrend"] },
  { id: "fayette", name: "Fayette", commonwealth: true },
  { id: "greater-allegheny", name: "Greater Allegheny", commonwealth: true },
  { id: "harrisburg", name: "Harrisburg", commonwealth: true, aliases: ["Capital College"] },
  { id: "hazleton", name: "Hazleton", commonwealth: true, aliases: ["Hazelton"] },
  { id: "lehigh-valley", name: "Lehigh Valley", commonwealth: true },
  { id: "mont-alto", name: "Mont Alto", commonwealth: true },
  { id: "new-kensington", name: "New Kensington", commonwealth: true },
  { id: "schuylkill", name: "Schuylkill", commonwealth: true },
  { id: "scranton", name: "Scranton", commonwealth: true },
  { id: "shenango", name: "Shenango", commonwealth: true },
  { id: "wilkes-barre", name: "Wilkes-Barre", commonwealth: true },
  { id: "york", name: "York", commonwealth: true },
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const spellings = (c: Campus) => [c.name, ...(c.aliases ?? [])];
const named = (c: Campus, text: string) =>
  spellings(c).some((s) => new RegExp(`\\b${escape(s)}\\b`, "i").test(text));

/** The campuses a suggested plan's campus label covers, as ids, in
 * CAMPUSES order. */
export function campusesOfPlanLabel(label: string): string[] {
  const at = label.indexOf(" at ");
  // The campus part follows the first " at ": "Accounting, B.S. at Abington
  // Campus". A label with none names its campus outright, or nothing.
  let text = at >= 0 ? label.slice(at + 4) : label;
  if (!text.trim()) return [];

  // "(except Altoona)": those campuses are taken out of "Commonwealth".
  const except = new Set<string>();
  text = text.replace(/\(\s*except ([^)]*)\)/gi, (_m, inner: string) => {
    for (const c of CAMPUSES) if (named(c, inner)) except.add(c.id);
    return "";
  });

  const out = new Set<string>();
  if (/\ball campuses\b/i.test(text)) for (const c of CAMPUSES) out.add(c.id);
  if (/\bcommonwealth campus(es)?\b/i.test(text)) {
    for (const c of CAMPUSES) if (c.commonwealth && !except.has(c.id)) out.add(c.id);
  }
  for (const c of CAMPUSES) {
    // "World Campus" says Campus in its name; every other campus is a word
    // or two the Bulletin may follow with "Campus" or not.
    if (named(c, text)) out.add(c.id);
  }
  return CAMPUSES.filter((c) => out.has(c.id)).map((c) => c.id);
}

/** Every campus any of these suggested-plan labels covers. */
export function campusesOfPlans(labels: string[]): string[] {
  const all = new Set(labels.flatMap(campusesOfPlanLabel));
  return CAMPUSES.filter((c) => all.has(c.id)).map((c) => c.id);
}

/** The suggested plan for this campus, or null where none covers it.
 *
 * The MOST SPECIFIC one: "at Abington Campus" over "at University Park
 * Campus and Commonwealth Campuses", which also covers Abington but is
 * written for everywhere (#74 review). Ties go to the earlier plan. */
export function planIndexForCampus(labels: string[], campus: string): number | null {
  let best: { i: number; breadth: number } | null = null;
  labels.forEach((l, i) => {
    const covers = campusesOfPlanLabel(l);
    if (!covers.includes(campus)) return;
    if (!best || covers.length < best.breadth) best = { i, breadth: covers.length };
  });
  return best ? (best as { i: number }).i : null;
}
