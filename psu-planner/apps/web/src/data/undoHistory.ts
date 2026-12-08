/** Undo and Redo for the plan in view (#73).
 *
 * One history per tab: the student's Plan is "plan", a what-if is its id.
 * Each holds the versions of the plan in view as they were just before a
 * change, with the change's label, and a matching redo stack. It lives only
 * in the page: the owner chose "this visit only", and Plan history keeps
 * older versions across reloads.
 */
import type { PlanDoc } from "@psu-planner/engine";

export const UNDO_LIMIT = 50;

/** The tab key for the plan in view. */
export const tabOf = (candidateId: string | null): string => candidateId ?? "plan";

interface Entry {
  view: PlanDoc;
  label: string;
}

export class UndoHistory {
  private tabs = new Map<string, { undo: Entry[]; redo: Entry[] }>();

  private tab(key: string) {
    let t = this.tabs.get(key);
    if (!t) this.tabs.set(key, (t = { undo: [], redo: [] }));
    return t;
  }

  /** A change is about to replace `before`. A new change ends any redo. */
  record(key: string, before: PlanDoc, label: string): void {
    const t = this.tab(key);
    t.undo.push({ view: before, label });
    if (t.undo.length > UNDO_LIMIT) t.undo.splice(0, t.undo.length - UNDO_LIMIT);
    t.redo = [];
  }

  /** The version to go back to, with `current` kept for Redo. */
  takeUndo(key: string, current: PlanDoc): Entry | null {
    const t = this.tab(key);
    const e = t.undo.pop();
    if (!e) return null;
    t.redo.push({ view: current, label: e.label });
    return e;
  }

  /** The version to go forward to, with `current` kept for Undo. */
  takeRedo(key: string, current: PlanDoc): Entry | null {
    const t = this.tab(key);
    const e = t.redo.pop();
    if (!e) return null;
    t.undo.push({ view: current, label: e.label });
    return e;
  }

  /** What Undo and Redo would do on this tab: the labels, or null. */
  peek(key: string): { undo: string | null; redo: string | null } {
    const t = this.tabs.get(key);
    return { undo: t?.undo.at(-1)?.label ?? null, redo: t?.redo.at(-1)?.label ?? null };
  }

  forget(key: string): void {
    this.tabs.delete(key);
  }

  forgetAll(): void {
    this.tabs.clear();
  }
}

/** A write's cause, in the student's words. */
export function labelFor(cause: string | undefined): string {
  if (!cause || cause === "edit") return "your last change";
  if (cause === "optimize") return "re-plan";
  if (cause.startsWith("add program")) return "adding a program";
  if (cause.startsWith("remove program")) return "removing a program";
  if (cause.startsWith("change program")) return "changing your program";
  if (cause.startsWith("attach IUG")) return "adding a master's degree";
  if (cause === "detach IUG") return "removing the master's degree";
  if (cause === "renamed a what-if") return "renaming a what-if";
  // Writers that already speak to the student pass their own words.
  return cause;
}
