/** Undo and Redo in the toolbar, and their shortcuts (#73).
 *
 * Ctrl+Z / Ctrl+Shift+Z, Cmd on a Mac. Not while the student is
 * typing in a field, where the browser's own undo of their typing is what
 * they mean, and not while a dialog is open over the plan.
 */
import { useEffect } from "react";
import { usePlanner } from "../store";

const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
const MOD = MAC ? "⌘" : "Ctrl+";

function typingIn(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

export function UndoButtons({ onSay }: { onSay: (message: string) => void }) {
  const { undoable, undo, redo } = usePlanner();

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(MAC ? e.metaKey : e.ctrlKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      const wantsUndo = k === "z" && !e.shiftKey;
      const wantsRedo = k === "z" && e.shiftKey;
      if (!wantsUndo && !wantsRedo) return;
      if (typingIn(e.target) || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      const s = usePlanner.getState();
      onSay(wantsUndo ? s.undo() : s.redo());
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [onSay]);

  return (
    <span className="undo-buttons">
      <button
        type="button"
        aria-label="Undo"
        title={undoable.undo ? `Undo: ${undoable.undo} (${MOD}Z)` : "Nothing to undo"}
        disabled={!undoable.undo}
        onClick={() => onSay(undo())}
      >
        <span aria-hidden="true">↶</span>
      </button>
      <button
        type="button"
        aria-label="Redo"
        title={undoable.redo ? `Redo: ${undoable.redo} (${MOD}Shift+Z)` : "Nothing to redo"}
        disabled={!undoable.redo}
        onClick={() => onSay(redo())}
      >
        <span aria-hidden="true">↷</span>
      </button>
    </span>
  );
}
