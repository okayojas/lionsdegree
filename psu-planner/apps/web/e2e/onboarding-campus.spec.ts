/** Setup asks for the campus first (#74).
 *
 * The grouping rule is held in test/campus-programs.test.ts against the
 * shipped index. This is what a student sees.
 */
import { test, expect, expectNoA11yViolations } from "./fixtures";
import type { Page } from "@playwright/test";

async function setup(page: Page): Promise<void> {
  await page.goto("/plan/");
  await expect(page.getByRole("button", { name: /build my flowchart/i }).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".prog-item").first()).toBeVisible({ timeout: 30_000 });
}
const campus = (page: Page) => page.getByLabel("Where will you take most of your classes?");
const program = (page: Page, name: string) => page.locator(".prog-item", { hasText: name });
const elsewhere = (page: Page) => page.getByRole("button", { name: /Majors at other campuses/ });

test("asks for the campus before the major, and starts on not sure", async ({ page }) => {
  await setup(page);
  await expect(page.getByRole("heading", { name: "2 · Your campus" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "3 · Your major(s) and minor(s)" })).toBeVisible();
  await expect(campus(page)).toHaveValue("");
  // Not sure: the list as it always was, nothing set aside.
  await expect(elsewhere(page)).toHaveCount(0);
});

test("lists the campus's majors, and keeps other campuses' majors one click away", async ({ page }) => {
  await setup(page);
  await campus(page).selectOption({ label: "Abington" });
  await expect(program(page, "Accounting, B.S. (Abington)")).toBeVisible();
  // Behrend's Accounting has only Erie plans. (Some Behrend majors also
  // have a "Commonwealth Campuses" plan, and are rightly listed here.)
  await expect(program(page, "Accounting, B.S. (Behrend)")).toHaveCount(0);
  await expect(elsewhere(page)).toHaveAttribute("aria-expanded", "false");
  await elsewhere(page).click();
  await expect(program(page, "Accounting, B.S. (Behrend)")).toBeVisible();
  await expectNoA11yViolations(page, "setup with a campus chosen and other campuses open");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, "the campus step pushed the page sideways").toBeLessThanOrEqual(1);
});

test("search finds a major at another campus", async ({ page }) => {
  await setup(page);
  await campus(page).selectOption({ label: "Abington" });
  await page.getByPlaceholder(/Search majors and minors/).fill("Accounting");
  await expect(program(page, "Accounting, B.S. (Abington)")).toBeVisible();
  // A search opens the other campuses on its own: typing a major's name
  // always finds it.
  await expect(elsewhere(page)).toHaveAttribute("aria-expanded", "true");
  await expect(program(page, "Accounting, B.S. (Behrend)")).toBeVisible();
});

test("puts the other campuses line above the list, where it can be seen", async ({ page }) => {
  await setup(page);
  await campus(page).selectOption({ label: "Abington" });
  // Above the campus's 130-odd majors, not under them.
  const line = (await elsewhere(page).boundingBox())!;
  const list = (await page.locator(".prog-list").first().boundingBox())!;
  expect(line.y + line.height).toBeLessThanOrEqual(list.y + 0.5);
});

test("preselects the campus's plan for a major with several", async ({ page }) => {
  await setup(page);
  await campus(page).selectOption({ label: "Abington" });
  await page.getByPlaceholder(/Search majors and minors/).fill("Agricultural Science");
  await program(page, "Agricultural Science, B.S.").first().click();
  const plan = page.getByLabel("Campus plan for Agricultural Science, B.S.");
  await expect(plan).toBeVisible({ timeout: 15_000 });
  await expect(plan.locator("option:checked")).toHaveText(/Commonwealth Campuses/);
  // Changing the campus moves it.
  await campus(page).selectOption({ label: "University Park" });
  await expect(plan.locator("option:checked")).toHaveText(/University Park/);
});

test("prefers the campus's own plan to one written for every campus", async ({ page }) => {
  await setup(page);
  await campus(page).selectOption({ label: "Abington" });
  await page.getByPlaceholder(/Search majors and minors/).fill("Elementary and Early Childhood");
  await program(page, "Elementary and Early Childhood Education, B.S.").first().click();
  const plan = page.getByLabel("Campus plan for Elementary and Early Childhood Education, B.S.");
  await expect(plan.locator("option:checked")).toHaveText(/at Abington Campus$/, { timeout: 15_000 });
  // Chosen by hand, it stays put when the campus changes.
  await plan.selectOption({ index: 0 });
  await campus(page).selectOption({ label: "Altoona" });
  await expect(plan.locator("option:checked")).toHaveText(/University Park Campus and Commonwealth Campuses/);
});
