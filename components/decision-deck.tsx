// Centered single-card deck for the open workspace stage: one decision in focus
// at a time, with a quiet pager, local put-aside, and keyboard shortcuts.
import { useCallback, useEffect, useImperativeHandle, useMemo, type Ref, useState } from "react";
import { Button } from "@/components/ui/button";
import { canSend, type Board, type Decision } from "@/lib/board";
import { projectName, sortDecisions } from "@/lib/views";
import { DecisionCard } from "./decision-card";
import type { DecisionHandlers } from "./sections";
import { ownsShortcut } from "./shortcut-owner";

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}

function hasOpenDialog(): boolean {
  return typeof document !== "undefined" && document.querySelector('[role="dialog"]') !== null;
}

export function DecisionDeck({
  board,
  decisions,
  now,
  showProject,
  handlers,
  shortcutOwner,
  shortcutsEnabled = true,
  stepRef,
}: {
  board: Board;
  decisions: Decision[];
  now: number;
  showProject: boolean;
  handlers: DecisionHandlers;
  /** The board this deck belongs to; window shortcuts act here only when that board owns them (shortcut-owner). */
  shortcutOwner: symbol;
  /** Disable deck keyboard shortcuts while a drawer or modal is open. */
  shortcutsEnabled?: boolean;
  stepRef?: Ref<{ step(delta: number): void }>;
}) {
  // Ordered ids pushed to the back of the deck in this session (never dismisses or answers).
  const [asideIds, setAsideIds] = useState<string[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const ordered = useMemo(() => {
    const base = sortDecisions(decisions);
    if (asideIds.length === 0) return base;
    const asideOrder = new Map(asideIds.map((id, idx) => [id, idx]));
    const active: Decision[] = [];
    const aside: Decision[] = [];
    for (const item of base) {
      if (asideOrder.has(item.id)) aside.push(item);
      else active.push(item);
    }
    aside.sort((a, b) => (asideOrder.get(a.id) ?? 0) - (asideOrder.get(b.id) ?? 0));
    return [...active, ...aside];
  }, [decisions, asideIds]);

  // Drop stale put-aside ids once those decisions leave the board.
  useEffect(() => {
    if (asideIds.length === 0) return;
    const live = new Set(decisions.map((d) => d.id));
    const kept = asideIds.filter((id) => live.has(id));
    if (kept.length !== asideIds.length) setAsideIds(kept);
  }, [decisions, asideIds]);

  const activeIndex = useMemo(() => {
    if (ordered.length === 0) return -1;
    if (selectedId === null) return 0;
    const idx = ordered.findIndex((d) => d.id === selectedId);
    return idx >= 0 ? idx : 0;
  }, [ordered, selectedId]);

  const current = activeIndex >= 0 ? ordered[activeIndex]! : null;

  const step = useCallback(
    (delta: number) => {
      if (ordered.length <= 1 || activeIndex < 0) return;
      const next = (activeIndex + delta + ordered.length) % ordered.length;
      setSelectedId(ordered[next]!.id);
    },
    [ordered, activeIndex],
  );

  useImperativeHandle(stepRef, () => ({ step }), [step]);

  const putAside = useCallback(() => {
    if (!current || ordered.length <= 1) return;
    const nextCandidate = ordered[(activeIndex + 1) % ordered.length]!;
    setAsideIds((prev) => [...prev.filter((id) => id !== current.id), current.id]);
    setSelectedId(nextCandidate.id);
  }, [current, ordered, activeIndex]);

  useEffect(() => {
    if (!shortcutsEnabled || !current) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!ownsShortcut(shortcutOwner, event)) return;
      if (isTypingTarget(event.target) || hasOpenDialog()) return;
      if (!event.metaKey && !event.ctrlKey && !event.altKey) {
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          step(-1);
          return;
        }
        if (event.key === "ArrowRight") {
          event.preventDefault();
          step(1);
          return;
        }
      }
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && /^[1-9]$/.test(event.key)) {
        const option = current.options[Number(event.key) - 1];
        if (!option) return;
        const sent = handlers.sentFor(current);
        if (sent !== null || handlers.inFlight.has(current.id) || !canSend(current)) return;
        event.preventDefault();
        handlers.onChoose(current, option);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [shortcutsEnabled, current, step, handlers, shortcutOwner]);

  const count = ordered.length;
  const hasNewElsewhere = ordered.some((d, idx) => idx !== activeIndex && handlers.highlighted.has(d.id));

  return (
    <section aria-label="Needs you now" className="lb-deck" data-testid="decision-deck">
      {current === null ? (
        <div className="lb-stage-empty" role="status" data-testid="stage-empty">
          <p className="lb-stage-empty-title">All clear</p>
          <p className="lb-stage-empty-sub">Nothing needs you right now.</p>
        </div>
      ) : (
        <>
          <div className={count > 1 ? "lb-deck-stack lb-deck-stack-multi" : "lb-deck-stack"}>
            <DecisionCard
              key={current.id}
              decision={current}
              projectLabel={projectName(board, current.project)}
              showProject={showProject}
              now={now}
              sent={handlers.sentFor(current)}
              sending={handlers.inFlight.has(current.id)}
              onChoose={(option) => handlers.onChoose(current, option)}
              onExplain={handlers.onExplain}
              onSendText={handlers.onSendText}
              voice={handlers.voice}
              isNew={handlers.highlighted.has(current.id)}
              showShortcutHints
            />
          </div>

          <div className="lb-deck-pager" data-testid="deck-pager">
            <span className="lb-deck-count" aria-live="polite">
              {activeIndex + 1} of {count} waiting
              {hasNewElsewhere ? <span className="lb-deck-new-dot"> · new</span> : null}
            </span>
            {count > 1 ? (
              <div className="lb-deck-nav">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label="Previous decision"
                  onClick={() => step(-1)}
                >
                  Previous
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label="Put this decision aside"
                  onClick={putAside}
                >
                  Put aside
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label="Next decision"
                  onClick={() => step(1)}
                >
                  Next
                </Button>
              </div>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
