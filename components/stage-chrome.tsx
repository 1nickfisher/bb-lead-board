// Open-stage chrome: floating bottom Lead prompt pill, tucked corner
// micro-strips (Activity / Workspace), and dismissible drawers that keep
// secondary telemetry out of the main canvas until opened.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { BOARD_LIMITS, clip, type Board } from "@/lib/board";
import { projectStates } from "@/lib/project-status";
import { doneToday, projectSlice } from "@/lib/views";
import { appendText } from "./drafts";
import { Glyph } from "./glyphs";
import { HoldToTalkButton } from "./voice";

export type DrawerKind = "overview" | "activity" | null;

/** Floating pill prompt bar at the bottom of the open workspace. */
export function LeadComposer({
  voice,
  onSend,
}: {
  voice: boolean;
  onSend(text: string): Promise<void>;
}) {
  const id = useId();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);

  const submit = async () => {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    setSending(true);
    try {
      await onSend(trimmed);
      // Dictation can add to the draft while the send is pending; clear only what was sent (TYP-9379).
      setText((current) =>
        current.trim().startsWith(trimmed) ? current.trim().slice(trimmed.length).trimStart() : current,
      );
      toast.success("Sent to the lead");
    } catch (cause) {
      toast.error(`Not sent: ${cause instanceof Error ? cause.message : String(cause)}`);
    } finally {
      setSending(false);
    }
  };

  return (
    <form
      className="lb-composer"
      data-testid="lead-composer"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className="lb-sr" htmlFor={id}>
        Message the lead
      </label>
      <input
        id={id}
        type="text"
        className="lb-composer-input"
        value={text}
        disabled={sending}
        placeholder="Message the lead…"
        onChange={(event) => setText(event.target.value)}
      />
      {voice ? (
        <HoldToTalkButton
          label="Hold to dictate a message to the lead"
          // A single-line input cannot show a newline, so dictation joins with a space (TYP-9483).
          onText={(spoken) => setText((prev) => appendText(prev, spoken, " "))}
        />
      ) : null}
      <Button type="submit" size="sm" variant="secondary" disabled={sending || text.trim().length === 0}>
        Send
      </Button>
    </form>
  );
}

/** Two tucked bottom corner micro-strips that open Activity or Workspace drawers on demand. */
export function CornerBar({
  board,
  projectId,
  now,
  drawer,
  onToggleDrawer,
  loopsAttention,
}: {
  board: Board;
  projectId: string | null;
  now: number;
  drawer: DrawerKind;
  onToggleDrawer(kind: Exclude<DrawerKind, null>): void;
  loopsAttention?: number | null;
}) {
  // Done items name no project, so a project page counts only its own activity (TYP-9146).
  const done = projectId ? [] : doneToday(board, now);
  const slice = projectId ? projectSlice(board, projectId) : null;
  const recentCount = slice ? slice.recent.length : board.recent.length;
  const latest = slice ? slice.recent[0] : board.recent[0];
  const waiting = slice ? slice.decisions.length : board.decisions.length;
  const running = slice
    ? slice.inFlight.length
    : (board.stats?.workersRunning ?? board.inFlight.reduce((sum, g) => sum + g.items.length, 0));
  const states = projectStates(board, now);
  const blocked = states.filter((s) => s.blocked).length;

  const activityLabel =
    done.length > 0
      ? `Done today · ${done.length}`
      : latest
        ? clip(latest.text, BOARD_LIMITS.done.text)
        : recentCount > 0
          ? `Recent · ${recentCount}`
          : "Activity";

  const workspaceParts = [
    projectId ? "Project overview" : `${board.projects.length || 0} projects`,
    running > 0 ? `${running} running` : null,
    waiting > 0 ? `${waiting} waiting` : null,
    blocked > 0 && !projectId ? `${blocked} blocked` : null,
    typeof loopsAttention === "number" && loopsAttention > 0 ? `${loopsAttention} loops` : null,
  ].filter(Boolean);

  return (
    <footer className="lb-corners" aria-label="Workspace controls">
      <button
        type="button"
        className={drawer === "activity" ? "lb-corner-pill lb-corner-pill-active" : "lb-corner-pill"}
        data-testid="corner-activity"
        aria-expanded={drawer === "activity"}
        onClick={() => onToggleDrawer("activity")}
      >
        <Glyph name="check" className="lb-corner-icon" />
        <span className="lb-corner-text">{activityLabel}</span>
        {recentCount > 0 && done.length > 0 ? <span className="lb-corner-sub">· {recentCount} recent</span> : null}
      </button>

      <button
        type="button"
        className={drawer === "overview" ? "lb-corner-pill lb-corner-pill-active" : "lb-corner-pill"}
        data-testid="corner-overview"
        aria-expanded={drawer === "overview"}
        onClick={() => onToggleDrawer("overview")}
      >
        <Glyph name={blocked > 0 ? "alert" : "progress"} className="lb-corner-icon" />
        <span className="lb-corner-text">{workspaceParts.join(" · ")}</span>
        <kbd className="lb-kbd">⌘B</kbd>
      </button>
    </footer>
  );
}

/** Dismissible slide-up sheet for Overview (Projects/Stats/Launches) or Activity (Recent/Done). */
export function StageDrawer({
  title,
  testId,
  onClose,
  children,
}: {
  title: string;
  testId: string;
  onClose(): void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  // Focus moves into the drawer, so a control focused behind it cannot be activated (the stage is inert), and
  // returns to where it was when the drawer closes.
  useEffect(() => {
    const opener = document.activeElement;
    panel.current?.focus();
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="lb-drawer-backdrop"
      data-testid={`${testId}-backdrop`}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        tabIndex={-1}
        className="lb-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid={testId}
      >
        <div className="lb-drawer-hdr">
          <h3>{title}</h3>
          <Button type="button" size="sm" variant="ghost" aria-label={`Close ${title}`} onClick={onClose}>
            Close
          </Button>
        </div>
        <div className="lb-drawer-body">{children}</div>
      </div>
    </div>
  );
}
