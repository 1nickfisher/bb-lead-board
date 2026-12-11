// The Loops page: every scheduled job from loops.json, and the 7-day review.
// v1 is read-only. Resume and Fix send a chat phrase to the lead thread; the
// plugin never runs anything. "Looks good" is kept in this browser only.
import { useEffect, useId, useSyncExternalStore, type ReactNode } from "react";
import { toast } from "sonner";
import { experimental_usePluginId } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import type { ReadyConfig } from "@/lib/config";
import {
  groupLoops,
  lastRunText,
  loopFingerprint,
  loopPhrase,
  loopsFreshness,
  reviewRows,
  windowLabel,
  type Loop,
  type LoopAction,
  type LoopsFile,
  type ReviewRow,
} from "@/lib/loops";
import { Glyph, type GlyphName } from "./glyphs";
import { sentStore, type SentStore } from "./sent-store";
import { useLoops, useNow } from "./use-board";
import { useSendText } from "./use-sent";

export type LoopsScreen = "loops" | "review";

const STATUS: Partial<Record<Loop["state"], { word: string; glyph: GlyphName }>> = {
  failing: { word: "Failing", glyph: "alert" },
  paused: { word: "Paused", glyph: "pause" },
  running: { word: "Running", glyph: "progress" },
  unknown: { word: "Unknown", glyph: "question" },
};

/** The marks and sends of this window: Resume and Fix phrases, and Looks good clears. */
interface Acts {
  sent: SentStore;
  cleared: SentStore;
  send(loop: Loop, action: LoopAction): void;
  names: ReadonlySet<string>;
}

function Priority({ priority }: { priority: Loop["priority"] }) {
  return (
    <span className={`lb-l-pri lb-l-pri-${priority[1]}`}>
      <span aria-hidden="true">{priority}</span>
      <span className="lb-sr">Priority {priority[1]}</span>
    </span>
  );
}

function Status({ state }: { state: Loop["state"] }) {
  const look = STATUS[state];
  return look ? (
    <span className={`lb-l-st lb-l-st-${state}`} data-testid="loop-status">
      <Glyph name={look.glyph} />
      {look.word}
    </span>
  ) : null;
}

/** Resume and/or Fix for a paused or failing loop, or the sent note once one was tapped. */
function Buttons({ loop, label, acts, children }: { loop: Loop; label: string; acts: Acts; children?: ReactNode }) {
  const snapshot = useSyncExternalStore(acts.sent.subscribe, acts.sent.getSnapshot);
  const actions = loop.state === "failing" || loop.state === "paused" ? loop.actions : [];
  const sent = actions.map((a) => acts.sent.markForKey(loopPhrase(a, loop), loopFingerprint(loop), snapshot)).find(Boolean);
  return (
    <div className="lb-l-act">
      {sent ? (
        <p className="lb-sent" role="status" data-testid="loop-sent">
          Sent: waiting for the lead. You said "<span className="lb-phrase">{sent.phrase}</span>"
        </p>
      ) : (
        (["resume", "fix"] as const)
          .filter((action) => actions.includes(action))
          .map((action) => (
            <Button
              key={action}
              size="sm"
              variant={action === "resume" ? "default" : "outline"}
              className="lb-l-btn"
              data-testid={`loop-${action}`}
              data-phrase={loopPhrase(action, loop)}
              aria-label={`${action === "resume" ? "Resume" : "Fix"} ${label}`}
              disabled={snapshot.inFlight.has(loopPhrase(action, loop))}
              onClick={() => acts.send(loop, action)}
            >
              {action === "resume" ? "Resume" : "Fix"}
            </Button>
          ))
      )}
      {children}
    </div>
  );
}

function LoopRow({ loop, now, acts }: { loop: Loop; now: number; acts: Acts }) {
  const label = acts.names.has(loop.name) ? `${loop.name} on ${loop.machine.name}` : loop.name;
  const last = loop.lastRun ? lastRunText(loop.lastRun, now) : null;
  const reason = loop.reason ?? (loop.state === "paused" ? "Paused (no reason recorded)" : null);
  const showReason = reason !== null && loop.state !== "healthy" && loop.state !== "running";
  const hasActions = (loop.state === "failing" || loop.state === "paused") && loop.actions.length > 0;
  return (
    <li className={`lb-l-row lb-l-row-${loop.state}`} data-testid="loop-row" data-loop-id={loop.id} aria-label={label}>
      <div className="lb-l-head">
        <Priority priority={loop.priority} />
        <span className="lb-l-name">{loop.name}</span>
        <span className="lb-l-meta">{[loop.machine.name, loop.schedule.words, last].filter(Boolean).join(" · ")}</span>
        <Status state={loop.state} />
      </div>
      {showReason ? (
        <p className={`lb-l-reason lb-l-reason-${loop.state}`} data-testid="loop-reason">
          {reason}
        </p>
      ) : null}
      {hasActions ? <Buttons loop={loop} label={label} acts={acts} /> : null}
    </li>
  );
}

function ReviewItem({ row, acts }: { row: ReviewRow; acts: Acts }) {
  const { loop } = row;
  const label = acts.names.has(loop.name) ? `${loop.name} on ${loop.machine.name}` : loop.name;
  const needs = loop.review?.state === "needs-you";
  return (
    <li className={`lb-l-row lb-l-row-${needs ? "needs" : "done"}`} data-testid="review-row" data-loop-id={loop.id} aria-label={label}>
      <div className="lb-l-head">
        <Priority priority={loop.priority} />
        <span className="lb-l-name">{loop.name}</span>
        <span className="lb-l-meta">{loop.machine.name}</span>
        {needs ? <Status state={loop.state} /> : null}
      </div>
      {row.line ? <p className={`lb-l-reason ${needs ? `lb-l-reason-${loop.state}` : ""}`}>{row.line}</p> : null}
      {needs ? (
        <Buttons loop={loop} label={label} acts={acts}>
          <Button
            size="sm"
            variant="outline"
            className="lb-l-btn"
            data-testid="review-clear"
            aria-label={`Looks good: ${label}`}
            onClick={() => acts.cleared.markSentKey(row.key, row.fingerprint, "cleared")}
          >
            Looks good
          </Button>
        </Buttons>
      ) : null}
    </li>
  );
}

function Group({ id, testid, title, count, children }: { id: string; testid: string; title: string; count: number; children: ReactNode }) {
  return (
    <section className="lb-l-sec" aria-labelledby={id} data-testid={testid}>
      <h3 id={id}>
        {title} <span className="lb-l-count">{count}</span>
      </h3>
      <ul role="list" className="lb-l-list">
        {children}
      </ul>
    </section>
  );
}

function NowView({ file, now, acts }: { file: LoopsFile; now: number; acts: Acts }) {
  const id = useId();
  const groups = groupLoops(file);
  const rows = (list: Loop[]) => list.map((loop) => <LoopRow key={loop.id} loop={loop} now={now} acts={acts} />);
  return (
    <>
      {groups.attention.length > 0 ? (
        <Group id={`${id}a`} testid="loops-section-attention" title="Paused or failing" count={groups.attention.length}>
          {rows(groups.attention)}
        </Group>
      ) : null}
      {groups.running.length > 0 ? (
        <Group id={`${id}r`} testid="loops-section-running" title="Running" count={groups.running.length}>
          {rows(groups.running)}
        </Group>
      ) : null}
      {groups.unknown.length > 0 ? (
        <Group id={`${id}u`} testid="loops-section-unknown" title="Unknown" count={groups.unknown.length}>
          {rows(groups.unknown)}
        </Group>
      ) : null}
      {groups.healthy.length > 0 ? (
        <details open className="lb-l-sec" data-testid="loops-section-healthy">
          <summary>
            <h3 id={`${id}h`}>
              Healthy <span className="lb-l-count">{groups.healthy.length}</span>
            </h3>
          </summary>
          <ul role="list" className="lb-l-list" aria-labelledby={`${id}h`}>
            {rows(groups.healthy)}
          </ul>
        </details>
      ) : null}
      {file.loops.length === 0 ? <p className="lb-empty">No loops reported yet.</p> : null}
    </>
  );
}

function ReviewView({ file, acts }: { file: LoopsFile; acts: Acts }) {
  const id = useId();
  const clearedSnapshot = useSyncExternalStore(acts.cleared.subscribe, acts.cleared.getSnapshot);
  const review = reviewRows(file, new Map(Object.entries(clearedSnapshot.marks).map(([key, mark]) => [key, mark.fingerprint])));
  if (review.needs.length === 0 && review.done.length === 0) {
    return (
      <p className="lb-empty" role="status" data-testid="review-empty">
        All clear
      </p>
    );
  }
  return (
    <>
      {review.needs.length > 0 ? (
        <Group id={`${id}n`} testid="review-section-needs" title="Needs you" count={review.needs.length}>
          {review.needs.map((row) => (
            <ReviewItem key={row.key} row={row} acts={acts} />
          ))}
        </Group>
      ) : null}
      {review.done.length > 0 ? (
        <section className="lb-l-sec" aria-labelledby={`${id}d`} data-testid="review-section-done">
          <div className="lb-l-sec-row">
            <h3 id={`${id}d`}>
              Done <span className="lb-l-count">{review.done.length}</span>
            </h3>
            <Button
              size="sm"
              variant="outline"
              className="lb-l-btn"
              data-testid="review-clear-all"
              aria-label={`All look good: ${review.done.length} done`}
              onClick={() => review.done.forEach((row) => acts.cleared.markSentKey(row.key, row.fingerprint, "cleared"))}
            >
              All look good
            </Button>
          </div>
          <ul role="list" className="lb-l-list">
            {review.done.map((row) => (
              <ReviewItem key={row.key} row={row} acts={acts} />
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

export function LoopsPage({
  config,
  screen,
  onNavigate,
}: {
  config: ReadyConfig;
  screen: LoopsScreen;
  onNavigate(screen: LoopsScreen | null): void;
}) {
  const { value: file, error, loading } = useLoops(config.hostId, config.path, true);
  const now = useNow();
  const sendText = useSendText(config.leadThreadId);
  const pluginId = experimental_usePluginId();
  const sent = sentStore(`${pluginId}:loops-sent`);
  const cleared = sentStore(`${pluginId}:loops-cleared`);
  const titleId = useId();

  // A sent mark lives while the loop's snapshot is unchanged; Looks good only while its day and row are unchanged.
  useEffect(() => {
    if (file === null) return;
    sent.pruneKeys(new Map(file.loops.flatMap((loop) => loop.actions.map((a) => [loopPhrase(a, loop), loopFingerprint(loop)] as const))));
    cleared.pruneKeys(reviewRows(file, new Map()).keys);
  }, [file, sent, cleared]);

  const names = new Set<string>();
  const seen = new Set<string>();
  for (const loop of file?.loops ?? []) (seen.has(loop.name) ? names : seen).add(loop.name);
  const acts: Acts = {
    sent,
    cleared,
    names,
    send: (loop, action) => {
      const phrase = loopPhrase(action, loop);
      if (!sent.beginKey(phrase, loopFingerprint(loop))) return;
      sendText(phrase)
        .then(() => sent.markSentKey(phrase, loopFingerprint(loop), phrase))
        .catch((cause: unknown) => toast.error(`Not sent: ${cause instanceof Error ? cause.message : String(cause)}`))
        .finally(() => sent.end(phrase));
    },
  };
  const fresh = file ? loopsFreshness(file, now) : null;

  return (
    <div className="lb lb-root">
      <button type="button" className="lb-back" onClick={() => onNavigate(null)}>
        <Glyph name="back" />
        Lead board
      </button>
      <section data-testid={screen === "loops" ? "loops-page" : "loops-review"} aria-labelledby={titleId} className="lb-l">
        <header className="lb-hdr">
          <h2 id={titleId}>Loops</h2>
          <span className="lb-muted" data-testid={screen === "loops" ? "loops-freshness" : "review-window"}>
            {file ? (screen === "loops" ? fresh?.label : windowLabel(file)) : loading ? "loading…" : ""}
          </span>
        </header>
        <nav className="lb-l-tabs" aria-label="Loops views">
          <button type="button" aria-current={screen === "loops" ? "page" : undefined} onClick={() => onNavigate("loops")}>
            Now
          </button>
          <button type="button" aria-current={screen === "review" ? "page" : undefined} onClick={() => onNavigate("review")}>
            Review
          </button>
        </nav>
        {error !== null ? (
          <div className="lb-banner lb-banner-error" role="alert" data-testid="loops-read-error">
            {error.endsWith(".") ? error : `${error}.`}
            {file ? " Showing the last good snapshot." : null}
          </div>
        ) : null}
        {fresh?.stale ? (
          <div className="lb-banner" role="status" data-testid="loops-stale-banner">
            {fresh.ago ? `Loops last checked ${fresh.ago}.` : "Loops have no valid check time, so they may be out of date."}
          </div>
        ) : null}
        {file === null ? (
          loading ? (
            <div className="lb-empty" role="status">
              Loading loops…
            </div>
          ) : null
        ) : screen === "loops" ? (
          <NowView file={file} now={now} acts={acts} />
        ) : (
          <ReviewView file={file} acts={acts} />
        )}
      </section>
    </div>
  );
}
