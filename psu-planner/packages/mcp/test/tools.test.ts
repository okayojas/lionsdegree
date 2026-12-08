/** The MCP tool surface, called directly.
 *
 * The seam is the DISPATCHER, not the transport: protocol framing is the
 * SDK's job and testing it would assert a library rather than this project's
 * behaviour. Everything here is about what a student's assistant is told. */
import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { executeTool, listTools, loadContext, type ToolContext } from "../src/tools.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const CATALOG = path.resolve(here, "..", "catalog");
const planPath = path.join(here, "fixtures", "plan.json");

let ctx: ToolContext;
beforeAll(async () => {
  ctx = await loadContext({ planPath, catalogRoot: CATALOG });
});

const call = (name: string, args: Record<string, unknown> = {}) => executeTool(name, args, ctx);

describe("the tool surface", () => {
  it("offers the read tools", () => {
    const names = listTools().map((t) => t.name);
    for (const n of ["get_plan", "search_catalog", "audit_requirements"]) expect(names).toContain(n);
  });

  it("gates the one tool that can destroy work behind explicit consent", () => {
    // Until #13 this test asserted that NO mutating tool existed. That was
    // true then and is false now, so it asserts the thing that outlived the
    // ticket instead: a model must not be able to drop a required course by
    // reading a description and deciding the student meant it.
    const remove = listTools().find((t) => t.name === "remove_course");
    expect(remove, "remove_course is not declared").toBeDefined();
    const schema = JSON.stringify(remove!.inputSchema);
    expect(schema).toContain("user_explicitly_asked");
    expect(remove!.description).toMatch(/explicit|confirm|ask/i);
  });

  it("describes every tool it offers", () => {
    for (const t of listTools()) {
      expect(t.description.length, t.name).toBeGreaterThan(20);
      expect(t.inputSchema, t.name).toBeTruthy();
    }
  });

  it("refuses a tool it does not have", async () => {
    const r = (await call("delete_everything")) as { error?: string };
    expect(r.error).toMatch(/unknown tool/i);
  });
});

describe("get_plan", () => {
  it("reports the student's terms, courses and open slots", async () => {
    const r = (await call("get_plan")) as { programs: string[]; terms: { label: string; courses: unknown[] }[]; edition: string };
    expect(r.programs.length).toBeGreaterThan(0);
    expect(r.terms.length).toBeGreaterThan(0);
    expect(r.terms[0].label).toMatch(/Fall|Spring|Summer/);
  });

  it("says which bulletin Edition governs the plan", async () => {
    // A student's requirements come from the Edition they started under, so an
    // assistant answering without knowing it can be confidently wrong.
    const r = (await call("get_plan")) as { edition: string };
    expect(r.edition).toMatch(/^\d{4}-\d{4}$/);
  });
});

describe("search_catalog", () => {
  it("finds courses by topic, not only by code", async () => {
    const r = (await call("search_catalog", { query: "robotics" })) as { code: string }[];
    expect(Array.isArray(r)).toBe(true);
    expect(r.length).toBeGreaterThan(0);
  });

  it("finds a course by its code", async () => {
    const r = (await call("search_catalog", { query: "CMPSC 465" })) as { code: string }[];
    expect(r.map((c) => c.code)).toContain("CMPSC 465");
  });

  it("caps how much it returns, so one call cannot flood the context", async () => {
    const r = (await call("search_catalog", { query: "engineering", limit: 500 })) as unknown[];
    expect(r.length).toBeLessThanOrEqual(25);
  });
});

describe("get_course_details", () => {
  it("returns the facts an assistant needs to answer about one course", async () => {
    const r = (await call("get_course_details", { code: "MATH 141" })) as Record<string, unknown>;
    expect(r.code).toBe("MATH 141");
    expect(r.title).toBeTruthy();
    expect(r.credits).toBeTruthy();
  });

  it("publishes no description prose, and says what the course covers instead", async () => {
    // The Bulletin's description is Penn State's writing and is not shipped
    // (DECISIONS.md 5.1). A student's assistant gets extracted topic terms --
    // facts about the course -- plus the link to the text itself.
    const r = (await call("get_course_details", { code: "MATH 141" })) as {
      description?: string; keywords?: string[]; bulletin_url?: string;
    };
    expect(r.description ?? "").toBe("");
    expect(r.keywords?.length, "no keywords to describe the course").toBeGreaterThan(0);
    expect(r.bulletin_url).toMatch(/^https?:\/\//);
  });

  it("says plainly when a code is not in the catalog", async () => {
    const r = (await call("get_course_details", { code: "FAKE 999" })) as { error?: string };
    expect(r.error).toMatch(/not in/i);
  });
});

describe("get_prereq_chain", () => {
  it("returns the whole chain in one call", async () => {
    // One call rather than a walk: a per-step loop blew the message cap and
    // timed out a real conversation (DECISIONS.md 4, get_prereq_chain).
    const r = (await call("get_prereq_chain", { code: "MATH 141" })) as Record<string, unknown>;
    expect(r.code).toBe("MATH 141");
    expect(r).toHaveProperty("prerequisites");
  });
});

describe("search_programs", () => {
  it("finds a major by name", async () => {
    const r = (await call("search_programs", { query: "engineering science" })) as { matches: { slug: string }[] };
    expect(r.matches.length).toBeGreaterThan(0);
  });

  it("does not claim a program is absent when it exists at another campus", async () => {
    const r = (await call("search_programs", { query: "accounting" })) as { note: string };
    expect(r.note).toMatch(/campus/i);
  });
});

describe("audit_requirements", () => {
  it("reports progress against the plan's programs", async () => {
    const r = (await call("audit_requirements")) as { programs: { slug: string }[] };
    expect(r.programs.length).toBeGreaterThan(0);
  });

  it("counts, and marks, a course the student counted toward an elective the Bulletin doesn't list (#72)", async () => {
    // HIST 497 is on no engineering list. The student counted it toward a
    // Technical Elective, as course details lets them; the connector must
    // agree with the planner that it counts, and say it was their call.
    const whole = JSON.parse(fs.readFileSync(planPath, "utf-8"));
    whole.plan.slotFills = { ...whole.plan.slotFills, "EL-6-9": "HIST 497" };
    whole.plan.countedFills = { "EL-6-9": { program: "engineering-engineering-science-bs", label: "Technical Elective" } };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lionsdegree-counted-"));
    const counted = path.join(dir, "plan.json");
    fs.writeFileSync(counted, JSON.stringify(whole));
    const c = await loadContext({ planPath: counted, catalogRoot: CATALOG });
    const r = (await executeTool("audit_requirements", {}, c)) as {
      programs: { audit: { sections: { rules: { used: string[]; counted?: string[] }[] }[] } }[];
      counted_note: string;
    };
    const rules = r.programs[0]!.audit.sections.flatMap((s) => s.rules);
    const rule = rules.find((x) => x.counted?.includes("HIST 497"));
    expect(rule, "the counted course is not marked on any requirement").toBeDefined();
    expect(rule!.used).toContain("HIST 497");
    expect(r.counted_note).toMatch(/confirm with your adviser/);
  });
});

describe("it needs nothing from the network", () => {
  it("reads only files inside the package and the student's plan", async () => {
    // No account, no key, no fetch. The whole point is that running it costs
    // the project nothing and tells no one what a student is studying.
    expect(fs.existsSync(path.join(CATALOG, "editions.json"))).toBe(true);
    const src = fs.readFileSync(path.resolve(here, "..", "src", "tools.ts"), "utf-8");

    // The property is NO OUTBOUND REQUEST, and the proxy for it is "no fetch
    // and no foreign URL". Two hosts are allowed as URLs because they are
    // handed to the student as links, never opened here: the Bulletin a
    // course cites, and lionsdegree.com/plan/ which discovery returns so the
    // planner can build the flowchart this package has no grids for.
    expect(src, "a fetch in a package whose premise is that it makes none").not.toMatch(/\bfetch\s*\(/);
    const urls = [...src.matchAll(/https?:\/\/[^\s"'`$)]+/g)].map((m) => new URL(m[0]).hostname);
    const allowed = new Set(["bulletins.psu.edu", "lionsdegree.com"]);
    expect(
      [...new Set(urls)].filter((h) => !allowed.has(h)),
      "a host this package has no business naming",
    ).toEqual([]);
  });
});

describe("a catalog it cannot read", () => {
  /** The old reader swallowed every error and returned an empty catalog, so
   * the server started cleanly and then answered "MATH 141 is not in the
   * 2025-2026 catalog" for every course. A confident wrong answer is the one
   * outcome this package is built to avoid (iron rule 2). */
  /** A catalog root holding only the edition the fixture plan pins, so the
   * server gets past the "this build has no such bulletin" check and reaches
   * the reader -- which is what these tests are about. */
  const ED = (JSON.parse(fs.readFileSync(planPath, "utf-8")).plan.edition ?? "2026-2027") as string;
  const scratch = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "lionsdegree-cat-"));
    fs.mkdirSync(path.join(root, ED));
    fs.writeFileSync(path.join(root, "editions.json"), JSON.stringify({ editions: [ED], latest: ED }));
    return root;
  };

  it("refuses to start when the course index is missing", async () => {
    const root = scratch();
    fs.writeFileSync(path.join(root, ED, "program-requirements.json"), JSON.stringify({ a: {} }));
    await expect(loadContext({ planPath, catalogRoot: root })).rejects.toThrow(/course index/i);
  });

  it("refuses to start when the course index is present but empty", async () => {
    const root = scratch();
    fs.writeFileSync(path.join(root, ED, "audit-index.json"), JSON.stringify({ courses: [] }));
    fs.writeFileSync(path.join(root, ED, "program-requirements.json"), JSON.stringify({ a: {} }));
    // Parsed-but-empty is the same failure wearing a different hat.
    await expect(loadContext({ planPath, catalogRoot: root })).rejects.toThrow(/empty/i);
  });

  it("says how to fix it", async () => {
    const root = scratch();
    fs.writeFileSync(path.join(root, ED, "audit-index.json"), "{ not json");
    await expect(loadContext({ planPath, catalogRoot: root })).rejects.toThrow(/sync-catalog/);
  });
});

describe("discover_programs", () => {
  it("turns an interest into real credentials with a computed overlap", async () => {
    const r = (await call("discover_programs", { interest: "machine learning and clean energy" })) as {
      combinations: { major: { slug: string }; also: { slug: string; type: string }[]; credits_counting_twice: number }[];
    };
    expect(r.combinations.length, "nothing found for a mainstream interest").toBeGreaterThan(0);
    for (const c of r.combinations) {
      // Iron rule 1 at the tool boundary: a recommender that invents a
      // plausible-sounding minor is the same failure as a transcriber that
      // invents a plausible-sounding course.
      expect(ctx.data.programs[c.major.slug], `${c.major.slug} is not a real program`).toBeTruthy();
      for (const a of c.also) {
        expect(ctx.data.programs[a.slug], `${a.slug} is not a real program`).toBeTruthy();
        expect(["minor", "certificate"]).toContain(a.type);
      }
      expect(Number.isFinite(c.credits_counting_twice)).toBe(true);
    }
  });

  it("tells the model to say nothing rather than fill the gap from memory", async () => {
    // The dangerous failure. An assistant handed an empty result will happily
    // name a program that does not exist at Penn State unless told not to.
    const r = (await call("discover_programs", { interest: "qwertyuiop zxcvbnm" })) as {
      combinations: unknown[]; note: string;
    };
    expect(r.combinations).toEqual([]);
    expect(r.note).toMatch(/do not suggest programs from memory/i);
  });

  it("refuses an empty interest instead of returning the catalog", async () => {
    const r = (await call("discover_programs", { interest: "  " })) as { error?: string };
    expect(r.error).toMatch(/required/i);
  });
});

describe("the handoff from discovery to a plan", () => {
  it("hands back a link that opens the real planner", async () => {
    const r = (await call("discover_programs", { interest: "artificial intelligence" })) as {
      combinations: { major: { slug: string }; also: { slug: string }[]; open_as_a_plan: string }[];
      note: string;
    };
    expect(r.combinations.length).toBeGreaterThan(0);
    const c = r.combinations[0];
    const url = new URL(c.open_as_a_plan);
    expect(url.pathname).toBe("/plan/");
    // Every slug in the link is one of the credentials just recommended --
    // not a name reconstructed from the program's title.
    const asked = url.searchParams.get("programs")!.split(" ");
    expect(asked).toEqual([c.major.slug, ...c.also.map((a) => a.slug)]);
    for (const slug of asked) expect(ctx.data.programs[slug], `${slug} is not a real program`).toBeTruthy();
  });

  it("tells the model not to invent a schedule it has no grids for", async () => {
    // This package bundles requirements, not suggested-plan grids. An
    // assistant writing out "Fall 2026: take these four" would be guessing
    // at term placement the engine exists to compute.
    const r = (await call("discover_programs", { interest: "artificial intelligence" })) as { note: string };
    expect(r.note).toMatch(/do not write out a schedule yourself/i);
  });
});
