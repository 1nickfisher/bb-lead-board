// Open-stage chrome: floating bottom Lead prompt pill, tucked corner
// micro-strips (Activity / Workspace), and dismissible drawers that keep
// secondary telemetry out of the main canvas until opened.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { BOARD_LIMITS, clip, type Board } from "@/lib/board";
import { projectStates } from "@/lib/project-status";
import { doneToday, openAssignments, projectSlice } from "@/lib/views";
import { composeReply } from "@/lib/reply";
import type { ComposerReply } from "./decision-reply";
import { appendText } from "./drafts";
import { Glyph } from "./glyphs";
import { HoldToTalkButton } from "./voice";

export type DrawerKind = "overview" | "activity" | null;

/** Floating pill prompt bar at the bottom of the open workspace. */
export function LeadComposer({
  voice,
  page = false,
  reply,
  suggestion,
  clearSuggestion,
  prompts = false,
  onSend,
  onPush,
}: {
  voice: boolean;
  page?: boolean;
  reply?: ComposerReply | null;
  suggestion?: string | null;
  clearSuggestion?(): void;
  prompts?: boolean;
  onSend(text: string): Promise<void>;
  onPush?(text: string): Promise<"sent" | "queued">;
}) {
  const id = useId();
  const [general, setGeneral] = useState("");
  const text = reply ? reply.draft : general;
  const setText = (change: string | ((value: string) => string)) => {
    if (reply) reply.setDraft(typeof change === "function" ? change : () => change);
    else setGeneral(change);
  };
  const relay = useRef(false);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);

  const editor = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (page && !document.querySelector('[role="dialog"]') &&
        !document.activeElement?.matches('input, textarea, [contenteditable=true]')) {
      editor.current?.focus({ preventScroll: true });
    }
  }, [page]);

  useEffect(() => {
    if (reply) editor.current?.focus();
  }, [reply?.draftKey]);

  const insert = (value: string) => {
    setText((current) => appendText(current, value, "\n"));
    editor.current?.focus();
  };
  const submit = async (push = false) => {
    const trimmed = text.trim();
    if (!trimmed || reply?.changed || sendingRef.current || (push && !onPush)) return;
    sendingRef.current = true;
    setSending(true);
    try {
      // Keep general voice drafts separate from a reply, including its prefix.
      const message = reply ? composeReply(reply.reference, trimmed)!
        : relay.current && !trimmed.startsWith("[voice relay]") ? "[voice relay] " + trimmed : trimmed;
      const delivery = push ? await onPush!(message) : (await onSend(message), "sent");
      if (!reply) relay.current = false;
      // Dictation can add to the draft while the send is pending; clear only what was sent (TYP-9379).
      setText((current) =>
        current.trim().startsWith(trimmed) ? current.trim().slice(trimmed.length).trimStart() : current,
      );
      reply?.close();
      if (push) toast.success(delivery === "queued" ? "The message is still queued" : "Pushed to the lead");
      else if (!page) toast.success("Sent to the lead");
    } catch (cause) {
      toast.error(push || page ? "Delivery unconfirmed. Check the Lead thread before retrying." : `Not sent: ${cause instanceof Error ? cause.message : String(cause)}`);
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  return (
    <>
    {!reply && suggestion && <div className="lb-suggestion" aria-label="Voice draft">
      <strong>Draft from Gemini</strong>
      <p>{suggestion}</p>
      <Button type="button" size="sm" variant="outline" disabled={sending} onClick={() => {
        relay.current = true;
        insert(suggestion);
        clearSuggestion?.();
      }}>Use draft</Button>
      <Button type="button" size="sm" variant="ghost" onClick={clearSuggestion}>Dismiss</Button>
    </div>}
    {reply && <div className="lb-reply-target" role="group" aria-label="Reply target">
      <Glyph name="reply" />
      <span id={id + "-topic"}>Replying to <strong>{reply.title}</strong>
        {reply.changed && <span> · Question changed or closed. Copy your draft before switching.</span>}
      </span>
      <button type="button" disabled={sending} aria-label="Return to general chat"
        title="Save this draft and return to general chat" onClick={() => { reply.close(); editor.current?.focus(); }}>×</button>
    </div>}
    <form
      className="lb-composer"
      data-testid="lead-composer"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className="lb-sr" htmlFor={id}>
        {reply ? "Reply to " + reply.title : "Message the lead"}
      </label>
      {page ? <textarea
        ref={editor}
        id={id}
        rows={1}
        className="lb-composer-input"
        value={text}
        readOnly={sending}
        placeholder={reply ? "Ask or comment on this decision…" : "Message the lead…"}
        aria-describedby={reply ? id + "-topic" : undefined}
        onChange={(event) => { if (!reply && !event.target.value) relay.current = false; setText(event.target.value); }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          void submit(!!onPush && (event.metaKey || event.ctrlKey));
        }}
      /> : <input
        id={id}
        type="text"
        className="lb-composer-input"
        value={text}
        disabled={sending}
        placeholder="Message the lead…"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (onPush && event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void submit(true);
          }
        }}
      />}
      {voice ? (
        <HoldToTalkButton
          // Discard pending transcription on target change, including a revised question.
          key={reply?.draftKey ?? "general"}
          label={reply ? "Hold to dictate a reply" : "Hold to dictate a message to the lead"}
          // A single-line input cannot show a newline, so dictation joins with a space (TYP-9483).
          onText={(spoken) => setText((prev) => appendText(prev, spoken, " "))}
        />
      ) : null}
      {!reply && relay.current && <span className="lb-muted">Voice draft</span>}
      <Button type="submit" size="sm" variant="secondary" disabled={sending || reply?.changed || text.trim().length === 0}>
        {reply ? "Send reply" : "Send"}
      </Button>
      {onPush && <Button type="button" size="sm" variant="outline" className="lb-composer-push"
        disabled={sending || reply?.changed || text.trim().length === 0}
        onClick={() => void submit(true)}><span title="Steer the current turn (⌘/Ctrl + Enter)">Push now</span></Button>}
    </form>
    {!reply && prompts && !text && !suggestion && <div className="lb-prompts">
      <button type="button" onClick={() => insert("What needs me?")}>What needs me?</button>
      <button type="button" onClick={() => insert("Check the latest review and summarize what changed.")}>Check the review</button>
    </div>}
    </>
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
  compact = false,
}: {
  board: Board;
  projectId: string | null;
  now: number;
  drawer: DrawerKind;
  onToggleDrawer(kind: Exclude<DrawerKind, null>): void;
  loopsAttention?: number | null;
  compact?: boolean;
}) {
  // The legacy activity drawer only shows Done today on the all-projects view.
  const done = projectId ? [] : doneToday(board, now);
  const slice = projectId ? projectSlice(board, projectId) : null;
  const recentCount = slice ? slice.recent.length : board.recent.length;
  const latest = slice ? slice.recent[0] : board.recent[0];
  const waiting = slice ? slice.decisions.length : board.decisions.length;
  const assignments = slice ? slice.inFlight.length : openAssignments(board);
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
    assignments > 0 ? `${assignments} open ${assignments === 1 ? "assignment" : "assignments"}` : null,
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
        {compact && <span>Activity</span>}
        <span className={compact ? "lb-sr" : "lb-corner-text"}>{activityLabel}</span>
        {!compact && recentCount > 0 && done.length > 0 ? <span className="lb-corner-sub">· {recentCount} recent</span> : null}
      </button>

      <button
        type="button"
        className={drawer === "overview" ? "lb-corner-pill lb-corner-pill-active" : "lb-corner-pill"}
        data-testid="corner-overview"
        aria-expanded={drawer === "overview"}
        onClick={() => onToggleDrawer("overview")}
      >
        <Glyph name={blocked > 0 ? "alert" : "progress"} className="lb-corner-icon" />
        {compact && <span>{projectId ? "Overview" : "Projects"}{loopsAttention ? " · " + loopsAttention + " loops" : ""}</span>}
        <span className={compact ? "lb-sr" : "lb-corner-text"}>{workspaceParts.join(" · ")}</span>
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
