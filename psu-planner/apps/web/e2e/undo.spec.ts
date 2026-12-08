/** Undo and Redo in the planner (#73).
 *
 * The rules (each tab its own history, the 50-change cap, what clears it)
 * are held in test/plan-undo.test.ts against the real store. This is the
 * part only a browser can show: the buttons, the shortcuts, and that the
 * plan on screen goes back.
 */
import { test, expect, expectNoA11yViolations } from "./fixtures";
import type { Page } from "@playwright/test";

const CODE = "PHIL 403";
const undoBtn = (page: Page) => page.getByRole("button", { name: "Undo", exact: true });
const redoBtn = (page: Page) => page.getByRole("button", { name: "Redo", exact: true });
const counted = (page: Page) => page.locator(".audit-counted", { hasText: CODE });

/** One change a student can see: count PHIL 403 toward a Technical Elective. */
async function makeAChange(page: Page): Promise<void> {
  const search = page.getByPlaceholder("Search courses by code or description");
  await search.click();
  await search.fill(CODE);
  await page.locator(".sr-item", { hasText: CODE }).first().click();
  const details = page.getByRole("dialog", { name: "Course details" });
  await details.getByRole("button", { name: "Count toward Technical Elective anyway" }).first().click({ timeout: 15_000 });
  await expect(counted(page)).toBeVisible({ timeout: 30_000 });
}

test("has nothing to undo on a plan just opened", async ({ planner }) => {
  await expect(undoBtn(planner)).toBeDisabled();
  await expect(redoBtn(planner)).toBeDisabled();
});

test("Undo takes a change back, Redo puts it back, and each says so", async ({ planner }) => {
  await makeAChange(planner);
  await expect(undoBtn(planner)).toBeEnabled();
  await expect(undoBtn(planner)).toHaveAttribute("title", new RegExp(`counting ${CODE} toward Technical Elective`));
  await expectNoA11yViolations(planner, "the planner with Undo available");

  await undoBtn(planner).click();
  await expect(counted(planner)).toHaveCount(0, { timeout: 30_000 });
  await expect(planner.getByRole("status").filter({ hasText: /^Undid counting/ }).first()).toBeVisible();
  await expect(redoBtn(planner)).toBeEnabled();

  await redoBtn(planner).click();
  await expect(counted(planner)).toBeVisible({ timeout: 30_000 });
  await expect(planner.getByRole("status").filter({ hasText: /^Redid counting/ }).first()).toBeVisible();
});

test("Ctrl+Z and Ctrl+Shift+Z do the same, but not while typing in a field", async ({ planner }) => {
  await makeAChange(planner);
  // Typing: the field's own undo, not the plan's.
  const search = planner.getByPlaceholder("Search courses by code or description");
  await search.click();
  await search.fill("abc");
  await planner.keyboard.press("ControlOrMeta+z");
  await expect(counted(planner)).toBeVisible();

  await search.fill("");
  await planner.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await planner.keyboard.press("ControlOrMeta+z");
  await expect(counted(planner)).toHaveCount(0, { timeout: 30_000 });
  await planner.keyboard.press("ControlOrMeta+Shift+z");
  await expect(counted(planner)).toBeVisible({ timeout: 30_000 });
});

test("forgets on reload (this visit only, by the owner's choice)", async ({ planner }) => {
  await makeAChange(planner);
  await planner.reload();
  await expect(planner.getByRole("banner")).toBeVisible({ timeout: 30_000 });
  // Not checked here: that the change survived the reload. The fixture
  // seeds its plan in an init script, which runs again on reload.
  await expect(undoBtn(planner)).toBeDisabled();
});
