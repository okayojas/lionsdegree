/** Setup lists the student's campus's majors first (#74), against the
 * programs index the planner actually ships. */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CAMPUSES } from "@psu-planner/engine";
import { programGroups } from "../src/data/campusPrograms";
import type { ProgramIndexEntry } from "../src/data/catalogClient";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "public", "catalog");
const editions = (JSON.parse(fs.readFileSync(path.join(root, "editions.json"), "utf-8")) as { editions: string[]; latest: string });
const indexOf = (ed: string) => JSON.parse(fs.readFileSync(path.join(root, ed, "programs_index.json"), "utf-8")) as ProgramIndexEntry[];
const index = indexOf(editions.latest);
const bySlug = (slug: string) => index.find((p) => p.slug === slug)!;

describe("the shipped index", () => {
  it("says, for every program in every edition, which campuses its plans are for", () => {
    const ids = new Set(CAMPUSES.map((c) => c.id));
    for (const ed of editions.editions) {
      for (const p of indexOf(ed)) {
        expect(Array.isArray(p.planCampuses), `${ed} ${p.slug} has no planCampuses`).toBe(true);
        for (const c of p.planCampuses!) expect(ids.has(c), `${p.slug}: unknown campus ${c}`).toBe(true);
      }
    }
  });

  it("puts a campus's own major at that campus", () => {
    expect(bySlug("abington-accounting-bs").planCampuses).toContain("abington");
    expect(bySlug("abington-accounting-bs").planCampuses).not.toContain("university-park");
  });
});

describe("the program list, with a campus chosen", () => {
  it("lists that campus's majors, and sets the rest aside without hiding them", () => {
    const g = programGroups(index, "abington", "");
    expect(g.here.map((p) => p.slug)).toContain("abington-accounting-bs");
    expect(g.here.every((p) => p.type === "major" && p.planCampuses!.includes("abington"))).toBe(true);
    expect(g.elsewhere.some((p) => p.slug.startsWith("behrend-"))).toBe(true);
    // Every listed major is in one group or the other.
    const listed = index.filter((p) => p.type === "major" && p.hasPlans).length;
    expect(g.here.length + g.elsewhere.length).toBe(listed);
  });

  it("finds a major at another campus by search", () => {
    const g = programGroups(index, "abington", "accounting");
    expect(g.elsewhere.map((p) => p.slug).some((s) => s.startsWith("behrend-") || s.startsWith("capital-"))).toBe(true);
    expect(g.here.map((p) => p.slug)).toContain("abington-accounting-bs");
  });

  it("lists minors and certificates unfiltered when searched for", () => {
    const g = programGroups(index, "abington", "minor");
    expect(g.others.length).toBeGreaterThan(0);
    expect(g.others.every((p) => p.type !== "major")).toBe(true);
  });
});

describe("the program list, with no campus chosen", () => {
  it("is the list it was before the campus step", () => {
    const g = programGroups(index, null, "");
    expect(g.here).toHaveLength(30);
    expect(g.elsewhere).toEqual([]);
    expect(g.others).toEqual([]);
  });
});
