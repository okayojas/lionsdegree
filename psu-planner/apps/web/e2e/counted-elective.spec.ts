/** Search fields you can see, and counting an unlisted course toward an
 * elective (#72).
 *
 * Runs in the light and the dark projects alike, so the contrast check is
 * made against both themes.
 */
import { test, expect, expectNoA11yViolations } from "./fixtures";
import type { Locator, Page } from "@playwright/test";

/** Contrast of a field's border against the first opaque thing behind the
 * field (WCAG 1.4.11 asks 3:1 of a component's boundary). */
async function borderContrast(field: Locator): Promise<number> {
  return field.evaluate((node) => {
    const lum = (c: number) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    const rgba = (css: string) => {
      const n = css.match(/[\d.]+/g)!.map(Number);
      const unit = css.startsWith("color(") ? 255 : 1;
      return { r: n[0]! * unit, g: n[1]! * unit, b: n[2]! * unit, a: n[3] ?? 1 };
    };
    const L = (c: { r: number; g: number; b: number }) => 0.2126 * lum(c.r) + 0.7152 * lum(c.g) + 0.0722 * lum(c.b);
    let ground = { r: 255, g: 255, b: 255, a: 1 };
    for (let up: Element | null = node.parentElement; up; up = up.parentElement) {
      const bg = rgba(getComputedStyle(up).backgroundColor);
      if (bg.a === 1) { ground = bg; break; }
    }
    const [a, b] = [L(rgba(getComputedStyle(node).borderTopColor)), L(ground)];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
}

async function expectSearchLook(field: Locator, where: string): Promise<void> {
  await expect(field, where).toBeVisible();
  await expect(field, `${where}: no magnifier`).toHaveCSS("background-image", /svg/);
  expect(await borderContrast(field), `${where}: the border disappears into the page`).toBeGreaterThanOrEqual(3);
  // Petrol blue before it is touched, so a student sees it is there.
  const petrol = await field.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--primary)";
    document.body.append(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  });
  await expect(field, `${where}: not blue at rest`).toHaveCSS("border-top-color", petrol);
}

test.describe("search fields stand out", () => {
  test("the course search in the toolbar", async ({ planner }) => {
    await expectSearchLook(planner.getByPlaceholder("Search courses by code or description"), "course search");
  });

  test("the program search in Your programs", async ({ planner }) => {
    await planner.getByRole("button", { name: /^Menu/ }).click();
    await planner.getByRole("menuitem", { name: /Your programs/ }).click();
    await expectSearchLook(planner.getByPlaceholder("Search majors, minors and certificates"), "Your programs");
  });

  test("the course picker for courses already taken", async ({ planner }) => {
    await planner.getByRole("button", { name: /^Menu/ }).click();
    await planner.getByRole("menuitem", { name: "Import courses / AP credit" }).click();
    await expectSearchLook(planner.getByPlaceholder("Search a course you've taken…"), "Import courses");
  });

  test("the program search in setup", async ({ page, colorScheme }) => {
    await page.addInitScript((theme) => window.localStorage.setItem("lionsdegree-theme", theme), colorScheme === "dark" ? "dark" : "light");
    await page.goto("/plan/");
    await expectSearchLook(page.getByPlaceholder(/Search majors and minors/), "setup");
  });
});

/** Open course details for a course from the toolbar search. */
async function lookUp(page: Page, code: string): Promise<Locator> {
  const search = page.getByPlaceholder("Search courses by code or description");
  await search.click();
  await search.fill(code);
  await page.locator(".sr-item", { hasText: code }).first().click();
  const details = page.getByRole("dialog", { name: "Course details" });
  await expect(details).toBeVisible();
  return details;
}

test.describe("counting an unlisted course toward an elective", () => {
  // PHIL 403 is on none of Engineering Science's elective lists.
  const CODE = "PHIL 403";

  test("offers it as a second choice, counts it, marks it, and takes it back with the course", async ({ planner }) => {
    const details = await lookUp(planner, CODE);
    const anyway = details.getByRole("button", { name: "Count toward Technical Elective anyway" }).first();
    await expect(anyway).toBeVisible({ timeout: 15_000 });
    // Not the plain Fill: the course is not on that list.
    await expect(details.getByRole("button", { name: "Fill Technical Elective" })).toHaveCount(0);
    await expect(details).toContainText("Not on the Bulletin's list");
    await expectNoA11yViolations(planner, "course details offering to count an unlisted course");
    await anyway.click();
    await expect(planner.getByRole("status").filter({ hasText: `Counted ${CODE}` }).first()).toBeVisible();

    // The requirements panel counts it, and says it was the student's call.
    const mark = planner.locator(".audit-counted", { hasText: CODE });
    await expect(mark).toBeVisible({ timeout: 30_000 });
    await expect(mark).toContainText("confirm with your adviser");

    // Removing the course puts the Slot back, and the mark goes with it.
    await planner.locator(".card", { hasText: CODE }).first().click();
    const card = planner.getByRole("dialog").filter({ hasText: CODE }).first();
    await card.getByRole("button", { name: "Empty this slot" }).click();
    await expect(planner.locator(".audit-counted", { hasText: CODE })).toHaveCount(0, { timeout: 30_000 });
  });
});
