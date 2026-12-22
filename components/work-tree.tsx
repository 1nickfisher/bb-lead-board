import { useEffect, useId, useMemo, useState } from "react";
import { useSdk } from "@get-bb/plugin-sdk/app";
import { clip, type Board } from "@/lib/board";
import { isThreadId } from "@/lib/config";
import { parseHref } from "@/lib/links";
import { projectName, sortRecent } from "@/lib/views";
import { formatAgo } from "@/lib/freshness";
import { BoardLink } from "./board-link";
import "./work-tree.css";

type Snapshot = { running: Set<string>; descendants: string[]; labels: Map<string, string> };
type Milestone = { text: string; at: string; source: "thread" | "task" };
type Work = { id: string; href: string | null; project: string; projectId: string | null; task: string | null;
  text: string; state: "working" | "waiting" | "blocked" | "open"; milestone?: Milestone };
const MILESTONE_AGE_MS = 7 * 24 * 60 * 60_000;
const FUTURE_SKEW_MS = 2 * 60_000;
const TASK_PREFIX = /^([A-Z][A-Z0-9]*-[1-9][0-9]*)(?=\b|:)/;

function recentMilestones(board: Board, now: number) {
  return sortRecent(board.recent, "newest", board).filter(event => {
    const at = Date.parse(event.at);
    return Number.isFinite(at) && at <= now + FUTURE_SKEW_MS && now - at <= MILESTONE_AGE_MS;
  });
}

function milestoneFor(events: Board["recent"], id: string, projectId: string | null,
  task: string | null, uniqueTask: boolean): Milestone | undefined {
  const linked = events.find(event => thread(event.link) === id);
  const matching = linked ?? (uniqueTask && projectId && task ? events.find(event =>
    !thread(event.link) && event.project === projectId && event.text.match(TASK_PREFIX)?.[1] === task) : undefined);
  return matching ? { text: clip(matching.text, 120), at: matching.at, source: linked ? "thread" : "task" } : undefined;
}
function thread(href: string | null) {
  const target = href && parseHref(href, null);
  return target && target.kind === "thread" ? target.threadId : null;
}

// Factory retries append a creation token, and bb may prefix a title
// with the same task key it already contains. Keep thread IDs for the link.
function sessionLabel(label: string): string {
  return clip(label.trim()
    .replace(/\s*\[factory-create:[0-9a-f]{32}\]$/i, "")
    .replace(/^([A-Z][A-Z0-9]*-\d+)(?:\s+\1\b)+/, "$1")
    .replace(/^([A-Z][A-Z0-9]*-\d+)\s+(?=[\p{L}\d])/u, "$1 · ")
    .trim(), 120);
}

// The board lists unfinished assignments, including parked ones. Only bb can
// tell us which of those threads are actually running a turn right now.
function useRunning(lead: string, pending: boolean | null) {
  const sdk = useSdk();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let loading = false;
    const refresh = async () => {
      if (loading || signal.aborted || document.visibilityState === "hidden") return;
      loading = true;
      try {
        const active = await sdk.threads.listRunning({ signal });
        if (signal.aborted) return;
        const running = new Set(active.map(item => item.id).filter(isThreadId));
        // Show every active session immediately, even while labels are loading.
        setSnapshot(previous => ({ running, descendants: previous?.descendants ?? [], labels: previous?.labels ?? new Map() }));
        const descendants: string[] = [];
        const activeIds = [...running].filter(id => id !== lead);
        const labels = new Map<string, string>();
        for (let offset = 0; offset < activeIds.length && !signal.aborted; offset += 24) {
          const ids = activeIds.slice(offset, offset + 24);
          // Limit lookups to active sessions. A long-lived Lead can have thousands of old children.
          try {
            const result = await sdk.threads.experimental_listAncestors({ threadIds: ids, signal });
            for (const thread of result.threads) {
              if (ids.includes(thread.threadId) && thread.ancestorIds.includes(lead)) descendants.push(thread.threadId);
            }
          } catch { /* An unavailable relationship does not hide an active session. */ }
          try {
            for (const row of await sdk.threads.resolveMentions({ threadIds: ids, signal })) {
              const label = sessionLabel(row.label ?? "");
              if (ids.includes(row.threadId) && label) labels.set(row.threadId, label);
            }
          } catch { /* The board already supplies task and role labels. */ }
        }
        if (!signal.aborted) setSnapshot({ running, descendants, labels });
      } catch {
        if (!signal.aborted) setSnapshot(null);
      } finally {
        loading = false;
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 12_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [sdk, lead, pending]);
  return snapshot;
}

export function workRows(board: Board, project: string | null, lead: string, live: Snapshot | null,
  now = Date.now()): Work[] {
  const rows: Work[] = [];
  const seen = new Set([lead]);
  for (const group of board.inFlight) {
    if (project !== null && group.project !== project) continue;
    for (const item of group.items) {
      const id = thread(item.link);
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      const working = !!id && live?.running.has(id);
      const state = working ? "working" : item.state === "blocked" ? "blocked" : item.state === "wait" ? "waiting" : "open";
      const label = working ? live?.labels.get(id) : null;
      const task = item.text.match(/^([A-Z][A-Z0-9]*-\d+): /)?.[1];
      const text = label ? (task && !label.includes(task) ? task + " · " : "") + label
        : item.text.replace(/ (?:running|blocked|needs a decision|needs attention)$/, "");
      rows.push({ id: id ?? "item-" + rows.length, href: item.link, project: projectName(board, group.project) ?? group.project,
        projectId: group.project, task: task ?? null, text: clip(text, 140), state });
    }
  }
  if (project === null && live) {
    for (const id of live.running) {
      if (!isThreadId(id) || seen.has(id)) continue;
      seen.add(id);
      rows.push({ id, href: "thread:" + id, project: live.descendants.includes(id) ? "Lead" : "Workspace",
        projectId: null, task: null, text: live.labels.get(id) ?? "Session · " + id.slice(-6), state: "working" });
    }
  }
  const events = recentMilestones(board, now);
  const taskCounts = new Map<string, number>();
  for (const row of rows) if (row.projectId && row.task) {
    const key = row.projectId + "\0" + row.task;
    taskCounts.set(key, (taskCounts.get(key) ?? 0) + 1);
  }
  for (const row of rows) if (row.state === "working") {
    const unique = !!row.projectId && !!row.task && taskCounts.get(row.projectId + "\0" + row.task) === 1;
    row.milestone = milestoneFor(events, row.id, row.projectId, row.task, unique);
  }
  const rank = { working: 0, open: 1, waiting: 2, blocked: 3 };
  return rows.sort((a, b) => rank[a.state] - rank[b.state]);
}

export function WorkTree({ board, project, lead, pending, stale, now }: {
  board: Board; project: string | null; lead: string; pending: boolean | null; stale: boolean; now: number;
}) {
  const snapshot = useRunning(lead, pending);
  const rows = useMemo(() => workRows(board, project, lead, snapshot, now), [board, project, lead, snapshot, now]);
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const working = rows.filter(item => item.state === "working");
  const recent = sortRecent(board.recent, "newest", board).find(event =>
    (project === null || event.project === project) && ["done", "reviewed", "merged", "released"].includes(event.kind));
  const leadActive = snapshot?.running.has(lead) ?? pending;
  const leadMilestone = leadActive && project === null
    ? milestoneFor(recentMilestones(board, now), lead, null, null, false) : undefined;
  const count = working.length + (leadActive ? 1 : 0);
  const summary = !snapshot ? "Agent status unavailable" : count ?
    count + (count === 1 ? " session running" : " sessions running") : "No active sessions";
  return <section className="lb-work" aria-label="Factory activity">
    <button className="lb-work-toggle" type="button" aria-controls={id} aria-expanded={expanded}
      onClick={() => setExpanded(value => !value)}>
      <span className="lb-work-lead" data-busy={leadActive === true}>
        <i aria-hidden="true" />{leadActive ? "Lead working" : leadActive === false ? "Lead ready" : "Lead"}
      </span>
      <span className="lb-work-line" />
      <span className="lb-work-nodes" aria-hidden="true">{working.map(row => <i key={row.id} title={row.text} />)}</span>
      <span>{summary}</span>
      <svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
    </button>
    <div id={id} className="lb-work-list">
      {leadMilestone && <p className="lb-work-lead-milestone" data-testid="lead-milestone">
        <span>Lead latest · {leadMilestone.text}</span><time>{formatAgo(leadMilestone.at, now)}</time>
      </p>}
      {working.map(row => <div className="lb-work-row" key={row.id} data-state={row.state}>
        <span className="lb-work-project">{clip(row.project, 40)}</span>
        <span className="lb-work-info"><BoardLink className="lb-work-task" href={row.href}>{row.text}</BoardLink>
          {row.milestone && <span className="lb-work-milestone" data-testid="session-milestone">
            <span>{row.milestone.source === "thread" ? "Latest" : "Task history"} · {row.milestone.text}</span><time>{formatAgo(row.milestone.at, now)}</time>
          </span>}</span>
        <span className="lb-work-signal" role="img" aria-label="Running"><i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" /></span>
      </div>)}
      {expanded && <div className="lb-work-counts">{stale ? "Last board snapshot · " : ""}
        {(["open", "waiting", "blocked"] as const).map(state =>
          rows.filter(row => row.state === state).length + " " + state).join(" · ")}
      </div>}
      {expanded && rows.filter(row => row.state !== "working").map(row => <div className="lb-work-row" key={row.id} data-state={row.state}>
        <span className="lb-work-project">{clip(row.project, 40)}</span>
        <BoardLink className="lb-work-task" href={row.href}>{row.text}</BoardLink>
        <span className="lb-work-state">{row.state}</span>
      </div>)}
      {!(expanded ? rows : working).length && recent && <div className="lb-work-row">
        <span className="lb-work-project">Latest</span>
        <BoardLink className="lb-work-task" href={recent.link}>{clip(recent.text, 120)}</BoardLink>
        <span>{formatAgo(recent.at, now)}</span>
      </div>}
    </div>
  </section>;
}
