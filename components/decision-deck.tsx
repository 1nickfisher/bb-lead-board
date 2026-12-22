// Centered single-card deck for the open workspace stage: one decision in focus
// at a time, with a quiet pager, local put-aside, and keyboard shortcuts.
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, type Ref, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { canSend, type Board, type Decision } from "@/lib/board";
import { projectName, sortDecisions } from "@/lib/views";
import { DecisionStack, type StackGroup } from "./decision-stack";
import type { SentMark } from "./use-sent";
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
  project,
  showEmpty,
  now,
  showProject,
  handlers,
  shortcutOwner,
  shortcutsEnabled = true,
  stepRef,
}: {
  board: Board;
  decisions: Decision[];
  project: string | null;
  showEmpty: boolean;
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
  const [selection, setSelection] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<StackGroup | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const card = useRef<HTMLDivElement>(null);

  const all = useMemo(() => {
    const base = sortDecisions(decisions, now);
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
  }, [decisions, asideIds, now]);

  // Drop stale put-aside ids once those decisions leave the board.
  useEffect(() => {
    if (asideIds.length === 0) return;
    const live = new Set(decisions.map((d) => d.id));
    const kept = asideIds.filter((id) => live.has(id));
    if (kept.length !== asideIds.length) setAsideIds(kept);
  }, [decisions, asideIds, now]);

  // A receipt is not a completion. It removes only this version of the question
  // from navigation, including when a different board panel answered it.
  const { ordered, progress } = useMemo(() => {
    const ordered: Decision[] = [];
    const progress: { decision: Decision; mark: SentMark }[] = [];
    for (const decision of all) {
      const mark = handlers.sentFor(decision);
      if (mark) progress.push({ decision, mark });
      else ordered.push(decision);
    }
    return { ordered, progress: progress.sort((a, b) => b.mark.sentAt - a.mark.sentAt) };
  }, [all, handlers.sentFor]);

  // Remember the order from a manual selection, including the wrap around.
  // A send finishing in the background must never displace a different card.
  const positions = new Map(ordered.map((decision, index) => [decision.id, index]));
  const selectedId = selection.find(id => positions.has(id));
  const activeIndex = selectedId ? positions.get(selectedId)! : 0;
  const current = ordered[activeIndex] ?? null;
  // A double tap can land on the replacement button as a fresh first click.
  // Keep this guard on the deck, across keyed card remounts. Keyboard and
  // assistive clicks (detail 0) still work immediately.
  const previous = useRef(current);
  const ignorePointerUntil = useRef(0);
  useLayoutEffect(() => {
    if (previous.current && previous.current.id !== current?.id && handlers.sentFor(previous.current)) {
      ignorePointerUntil.current = performance.now() + 400;
    }
    previous.current = current;
  }, [current, handlers.sentFor]);
  const select = useCallback((index: number) => {
    setSelection([...ordered.slice(index), ...ordered.slice(0, index)].map(d => d.id));
    setExpanded(null);
    setCollapsed(false);
  }, [ordered]);

  const step = useCallback(
    (delta: number) => {
      if (ordered.length <= 1) return;
      const next = (activeIndex + delta + ordered.length) % ordered.length;
      select(next);
    },
    [ordered, activeIndex, select],
  );

  useImperativeHandle(stepRef, () => ({ step }), [step]);

  const putAside = useCallback(() => {
    if (!current || ordered.length <= 1) return;
    step(1);
    setAsideIds((prev) => [...prev.filter((id) => id !== current.id), current.id]);
  }, [current, ordered, step]);

  useEffect(() => {
    if (!shortcutsEnabled || !current || collapsed || expanded) return;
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
        if (event.repeat) {
          event.preventDefault();
          return;
        }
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
  }, [shortcutsEnabled, current, collapsed, expanded, step, handlers, shortcutOwner]);

  const count = ordered.length;
  const hasNewElsewhere = ordered.some((d, idx) => idx !== activeIndex && handlers.highlighted.has(d.id));

  return (
    <section aria-label="Needs you now" className="lb-deck" data-testid="decision-deck">
      <DecisionStack
        board={board} project={project} now={now} waiting={ordered} progress={progress}
        current={current} expanded={expanded} setExpanded={setExpanded} collapsed={collapsed}
        onToggleCard={() => { setExpanded(null); setCollapsed(!collapsed); }}
        onPick={decision => {
          select(positions.get(decision.id)!);
          requestAnimationFrame(() => card.current?.focus());
        }}
      />
      {current === null ? showEmpty && !expanded && (
        <div className="lb-stage-empty" role="status" data-testid="stage-empty">
          <p className="lb-stage-empty-title">All clear</p>
          <p className="lb-stage-empty-sub">Nothing needs you right now.</p>
        </div>
      ) : !collapsed && (
        <>
          <div ref={card} tabIndex={-1} className={count > 1 ? "lb-deck-stack lb-deck-stack-multi" : "lb-deck-stack"}
            onClickCapture={event => {
              if (event.detail && performance.now() < ignorePointerUntil.current &&
                  event.target instanceof Element && event.target.closest(".lb-opts")) {
                event.preventDefault();
                event.stopPropagation();
              }
            }}>
            <DecisionCard
              key={current.id}
              decision={current}
              projectLabel={projectName(board, current.project)}
              showProject={showProject}
              now={now}
              sent={null}
              sending={handlers.inFlight.has(current.id)}
              onChoose={(option) => {
                setExpanded(null);
                handlers.onChoose(current, option);
              }}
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
