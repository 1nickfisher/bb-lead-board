// The board's sections: the home page and one project's view are both built
// from these.
import { useId, useState, type CSSProperties, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  BOARD_LIMITS,
  clip,
  type Board,
  type ComingUp,
  type Decision,
  type DecisionOption,
  type DoneItem,
  type InFlightGroup,
  type Project,
  type RecentEvent,
  type RecentKind,
} from "@/lib/board";
import { formatAgo } from "@/lib/freshness";
import {
  RECENT_SORTS,
  doneToday,
  openAssignments,
  filterRecent,
  projectName,
  projectSlice,
  sortDecisions,
  sortRecent,
  withEventKeys,
  type RecentSort,
} from "@/lib/views";
import { projectStates, projectsSummary, type ProjectStatus } from "@/lib/project-status";
import { replyTarget } from "@/lib/reply";
import { BoardLink } from "./board-link";
import { useDraft } from "./drafts";
import { ReplyBox, ReplyButton } from "./reply-box";
import { DecisionCard } from "./decision-card";
import { Glyph, type GlyphName } from "./glyphs";
import { LaunchGauge } from "./launch-gauge";
import type { SentMark } from "./use-sent";

export interface DecisionHandlers {
  inFlight: ReadonlySet<string>;
  sentFor(decision: Decision): SentMark | null;
  onChoose(decision: Decision, option: DecisionOption): void;
  onExplain(phrase: string): Promise<void>;
  /** Send Nick's own text to the lead thread (replies). */
  onSendText(text: string): Promise<void>;
  /** The voice setting is on. */
  voice: boolean;
  /** Decisions new since the panel opened, highlighted briefly. */
  highlighted: ReadonlySet<string>;
}

function Count({ value }: { value: number | null }) {
  return value === null ? <span aria-label="unknown">–</span> : <>{value}</>;
}

/* ---------- Stats ---------- */

function StatsStrip({ items }: { items: { label: string; value: number | null; onOpen?: () => void }[] }) {
  return (
    <section
      aria-label="Today"
      className="lb-stats"
      style={{ "--lb-stat-count": items.length } as CSSProperties}
    >
      {items.map((item) => {
        const body = (
          <>
            <span className="lb-stat-value">
              <Count value={item.value} />
            </span>
            <span className="lb-stat-label">{item.label}</span>
          </>
        );
        return item.onOpen ? (
          <button key={item.label} type="button" className="lb-stat lb-stat-link" onClick={item.onOpen}>
            {body}
          </button>
        ) : (
          <div key={item.label} className="lb-stat">
            {body}
          </div>
        );
      })}
    </section>
  );
}

/* ---------- Projects ---------- */

/** `label` is shown on the chip; `full` is its accessible wording. */
const STATUS: Record<ProjectStatus, { label: string; full: string; glyph: GlyphName }> = {
  urgent: { label: "Urgent", full: "needs you, urgent", glyph: "alert" },
  "needs-you": { label: "Needs you", full: "needs you", glyph: "clock" },
  active: { label: "Active", full: "active", glyph: "progress" },
  quiet: { label: "Quiet", full: "quiet", glyph: "circle" },
};

const PROJECTS_OPEN_KEY = "lead-board:projects-open";

/** Open or closed, remembered per window (session storage); closed by default. */
function useProjectsOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => {
    try {
      return sessionStorage.getItem(PROJECTS_OPEN_KEY) === "1";
    } catch {
      return false;
    }
  });
  const update = (next: boolean) => {
    setOpen(next);
    try {
      sessionStorage.setItem(PROJECTS_OPEN_KEY, next ? "1" : "0");
    } catch {
      // Private mode: the choice lasts for this view only.
    }
  };
  return [open, update];
}

/** The project list as an accordion: a one-line summary that opens to status chips. */
function ProjectChips({
  board,
  now,
  onOpen,
}: {
  board: Board;
  now: number;
  onOpen(id: string): void;
}) {
  const [open, setOpen] = useProjectsOpen();
  const listId = useId();
  const states = projectStates(board, now);
  return (
    <section className="lb-projects">
      <button
        type="button"
        className="lb-projects-toggle"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen(!open)}
      >
        <Glyph name="chevron" className={open ? "lb-projects-chev lb-projects-chev-open" : "lb-projects-chev"} />
        <span className="lb-projects-title">Projects</span>
        <span className="lb-projects-sum" data-testid="projects-summary">
          {projectsSummary(states)
            .split(" · ")
            .map((part, index) => (
              <span key={index} className="lb-projects-part">
                {index > 0 ? " · " : null}
                {part}
              </span>
            ))}
        </span>
      </button>
      {open ? (
        <nav id={listId} aria-label="Projects" className="lb-chips">
          {states.map(({ project, status, waiting, blocked }) => {
            const look = STATUS[status];
            const name = clip(project.name ?? project.id, BOARD_LIMITS.project.name);
            const described = [
              name,
              look.full,
              waiting > 0 ? `${waiting} waiting on you` : null,
              blocked ? "blocked work" : null,
            ]
              .filter(Boolean)
              .join(", ");
            return (
              <button
                key={project.id}
                type="button"
                className={`lb-chip lb-chip-${status}`}
                data-project-id={project.id}
                data-status={status}
                aria-label={described}
                title={described}
                onClick={() => onOpen(project.id)}
              >
                <Glyph name={look.glyph} className="lb-chip-icon" />
                <span className="lb-chip-name">{name}</span>
                {waiting > 0 ? <span className="lb-chip-badge">{waiting}</span> : null}
                <span className="lb-chip-status">{look.label}</span>
                {blocked ? <span className="lb-chip-sub">· blocked</span> : null}
              </button>
            );
          })}
        </nav>
      ) : null}
    </section>
  );
}

/** A project picker for narrow surfaces (the side panel). */
export function ProjectSwitcher({
  board,
  project,
  onChange,
}: {
  board: Board;
  project: string | null;
  onChange(id: string | null): void;
}) {
  if (board.projects.length === 0) return null;
  return (
    <label className="lb-switch">
      <span className="lb-sr">View</span>
      <select
        className="lb-select"
        aria-label="View"
        value={project ?? ""}
        onChange={(event) => onChange(event.target.value === "" ? null : event.target.value)}
      >
        <option value="">All projects</option>
        {board.projects.map((item) => (
          <option key={item.id} value={item.id}>
            {clip(item.name ?? item.id, BOARD_LIMITS.project.name)}
          </option>
        ))}
        {project !== null && !board.projects.some((item) => item.id === project) ? (
          <option value={project}>{project}</option>
        ) : null}
      </select>
    </label>
  );
}

/* ---------- Decisions ---------- */

function NeedsYou({
  board,
  decisions,
  now,
  showProject,
  handlers,
}: {
  board: Board;
  decisions: Decision[];
  now: number;
  showProject: boolean;
  handlers: DecisionHandlers;
}) {
  return (
    <section aria-label="Needs you now" className="lb">
      <h3 className="lb-sec">Needs you now · {decisions.length}</h3>
      {decisions.length === 0 ? (
        <div className="lb-empty">Nothing needs you right now.</div>
      ) : (
        sortDecisions(decisions, now).map((decision) => (
          <DecisionCard
            key={decision.id}
            decision={decision}
            projectLabel={projectName(board, decision.project)}
            showProject={showProject}
            now={now}
            sent={handlers.sentFor(decision)}
            sending={handlers.inFlight.has(decision.id)}
            onChoose={(option) => handlers.onChoose(decision, option)}
            onExplain={handlers.onExplain}
            onSendText={handlers.onSendText}
            voice={handlers.voice}
            isNew={handlers.highlighted.has(decision.id)}
          />
        ))
      )}
    </section>
  );
}

/* ---------- Recent ---------- */

const KIND: Record<RecentKind, { label: string; glyph: GlyphName }> = {
  merged: { label: "Merged", glyph: "merge" },
  released: { label: "Released", glyph: "release" },
  reviewed: { label: "Reviewed", glyph: "review" },
  decided: { label: "Decided", glyph: "decided" },
  started: { label: "Started", glyph: "start" },
  blocked: { label: "Blocked", glyph: "blocked" },
  done: { label: "Done", glyph: "check" },
  other: { label: "Update", glyph: "dot" },
};

const RECENT_PAGE = 20;

function RecentRow({
  event,
  glyph,
  meta,
  handlers,
}: {
  event: RecentEvent;
  glyph: GlyphName;
  meta: string;
  handlers: DecisionHandlers;
}) {
  const [replying, setReplying] = useState(false);
  const target = replyTarget({ kind: "event", event });
  const [draft, setDraft] = useDraft(target.draftKey);
  return (
    <li className="lb-ev" data-kind={event.kind}>
      <Glyph name={glyph} className={`lb-ev-icon lb-ev-${event.kind}`} />
      <div className="lb-ev-body">
        <span className="lb-ev-text">
          <BoardLink href={event.link}>{clip(event.text, BOARD_LIMITS.recent.text)}</BoardLink>
        </span>
        <span className="lb-ev-foot">
          <span className="lb-ev-meta">{meta}</span>
          <ReplyButton open={replying} label={`Reply: ${event.text}`} onToggle={() => setReplying((open) => !open)} />
        </span>
        {replying ? (
          <ReplyBox
            target={target}
            subject={event.text}
            draft={draft}
            setDraft={setDraft}
            voice={handlers.voice}
            onSend={handlers.onSendText}
            onClose={() => setReplying(false)}
          />
        ) : null}
      </div>
    </li>
  );
}

function RecentFeed({
  board,
  events,
  now,
  projectFilter,
  handlers,
}: {
  board: Board;
  events: RecentEvent[];
  now: number;
  handlers: DecisionHandlers;
  /** Offer the project filter (the home page). */
  projectFilter: boolean;
}) {
  const [sort, setSort] = useState<RecentSort>("newest");
  const [project, setProject] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const shown = sortRecent(filterRecent(events, projectFilter ? project : null), sort, board);
  const visible = all ? shown : shown.slice(0, RECENT_PAGE);
  return (
    <section aria-label="Recent" className="lb">
      <div className="lb-sec-row">
        <h3 className="lb-sec">Recent</h3>
        <div className="lb-tools">
          <select
            className="lb-select"
            aria-label="Sort recent activity"
            value={sort}
            onChange={(event) => setSort(event.target.value as RecentSort)}
          >
            {RECENT_SORTS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
          {projectFilter && board.projects.length > 0 ? (
            <select
              className="lb-select"
              aria-label="Filter recent activity by project"
              value={project ?? ""}
              onChange={(event) => setProject(event.target.value === "" ? null : event.target.value)}
            >
              <option value="">All projects</option>
              {board.projects.map((item) => (
                <option key={item.id} value={item.id}>
                  {clip(item.name ?? item.id, BOARD_LIMITS.project.name)}
                </option>
              ))}
            </select>
          ) : null}
        </div>
      </div>
      {shown.length === 0 ? (
        <div className="lb-empty">No recent activity.</div>
      ) : (
        <ol className="lb-feed">
          {withEventKeys(visible).map(({ key, event }) => {
            const kind = KIND[event.kind];
            const ago = formatAgo(event.at, now);
            const where = projectFilter ? projectName(board, event.project) : null;
            return (
              <RecentRow
                key={key}
                event={event}
                glyph={kind.glyph}
                meta={[kind.label, where ? clip(where, BOARD_LIMITS.project.name) : null, ago].filter(Boolean).join(" · ")}
                handlers={handlers}
              />
            );
          })}
        </ol>
      )}
      {!all && shown.length > RECENT_PAGE ? (
        <Button variant="outline" size="sm" className="lb-more" onClick={() => setAll(true)}>
          Show all {shown.length}
        </Button>
      ) : null}
    </section>
  );
}

/* ---------- Coming up, in flight, done ---------- */

export function ComingUpSection({ items, board }: { items: ComingUp[]; board: Board }) {
  if (items.length === 0) return null;
  return (
    <section aria-label="Coming up">
      <h3 className="lb-sec">Coming up</h3>
      <details>
        <summary>
          {items.length} {items.length === 1 ? "ask" : "asks"} the lead will bring when ready
        </summary>
        <ul>
          {items.map((item, index) => (
            <li key={index}>
              {item.after ? <span className="lb-wait">After {clip(item.after, BOARD_LIMITS.comingUp.after)}</span> : null}
              {item.after ? " · " : null}
              {item.project ? `${clip(projectName(board, item.project)!, BOARD_LIMITS.comingUp.project)}: ` : null}
              {clip(item.title, BOARD_LIMITS.comingUp.title)}
              {item.eta ? <span className="lb-muted"> · {clip(item.eta, BOARD_LIMITS.comingUp.eta)}</span> : null}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

const STATE: Record<"ok" | "wait" | "blocked", { className: string; label: string; glyph: GlyphName }> = {
  ok: { className: "lb-ok", label: "on track", glyph: "dot" },
  wait: { className: "lb-wait", label: "waiting", glyph: "clock" },
  blocked: { className: "lb-blocked", label: "blocked", glyph: "blocked" },
};

function InFlightItems({ items }: { items: InFlightGroup["items"] }) {
  return (
    <ul className="lb-flight">
      {items.map((item, index) => (
        <li key={index}>
          <Glyph name={STATE[item.state].glyph} className={STATE[item.state].className} label={STATE[item.state].label} />
          <BoardLink href={item.link}>{clip(item.text, BOARD_LIMITS.inFlight.text)}</BoardLink>
        </li>
      ))}
    </ul>
  );
}

export function InFlightSection({ groups, board }: { groups: InFlightGroup[]; board: Board }) {
  const visible = groups.filter((group) => group.items.length > 0);
  if (visible.length === 0) return null;
  return (
    <section aria-label="In flight">
      <h3 className="lb-sec">In flight</h3>
      <div className="lb">
        {visible.map((group) => {
          const blocked = group.items.filter((item) => item.state === "blocked").length;
          return (
            <details key={group.project}>
              <summary>
                {clip(projectName(board, group.project)!, BOARD_LIMITS.inFlightGroup.project)} · {group.items.length}
                {blocked > 0 ? <span className="lb-blocked"> · {blocked} blocked</span> : null}
              </summary>
              <InFlightItems items={group.items} />
            </details>
          );
        })}
      </div>
    </section>
  );
}

function DoneStrip({ items }: { items: DoneItem[] }) {
  if (items.length === 0) return null;
  return (
    <section aria-label="Done today">
      <details className="lb-done">
        <summary>
          <Glyph name="check" className="lb-st lb-st-done" />
          <span>Done today · {items.length}</span>
          <span className="lb-done-peek">{clip(items[0]!.text, BOARD_LIMITS.done.text)}</span>
        </summary>
        <ul>
          {items.map((item, index) => (
            <li key={index}>
              <BoardLink href={item.link}>{clip(item.text, BOARD_LIMITS.done.text)}</BoardLink>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

function Launches({ board, launches }: { board: Board; launches: Board["launches"] }) {
  if (launches.length === 0) return null;
  return (
    <section aria-label="Launches" className="lb">
      <h3 className="lb-sec">{launches.length === 1 ? "Launch" : "Launches"}</h3>
      {launches.map((launch) => (
        <LaunchGauge key={launch.id} launch={launch} projectLabel={projectName(board, launch.project)} />
      ))}
    </section>
  );
}

/* ---------- Open-stage drawer bodies ---------- */

export function OverviewDrawerBody({
  board,
  projectId,
  now,
  onOpenProject,
  onHome,
  loops,
  onOpenLeadThread,
}: {
  board: Board;
  projectId: string | null;
  now: number;
  onOpenProject(id: string): void;
  onHome(): void;
  loops?: { attention: number | null; onOpen(): void };
  onOpenLeadThread(): void;
}) {
  if (projectId !== null) {
    const slice = projectSlice(board, projectId);
    const project = slice.project;
    const name = project?.name ?? projectId;
    return (
      <div className="lb">
        <div className="lb-proj-top">
          <button type="button" className="lb-back" onClick={onHome}>
            <Glyph name="back" />
            All projects
          </button>
          <h4 className="lb-proj-name">
            <BoardLink href={project?.link ?? null}>{clip(name, BOARD_LIMITS.project.name)}</BoardLink>
          </h4>
          {project === null ? <p className="lb-muted">The board does not list this project.</p> : null}
        </div>
        <StatsStrip
          items={[
            { label: "Waiting on you", value: slice.decisions.length },
            { label: "In flight", value: slice.inFlight.length },
            { label: "Merged today", value: slice.stats?.prsMerged ?? project?.mergedToday ?? null },
            { label: "Released today", value: slice.stats?.releases ?? null },
          ]}
        />
        <Launches board={board} launches={slice.launches} />
        {slice.inFlight.length > 0 ? (
          <Plain title="In flight">
            <div className="lb-panel">
              <InFlightItems items={slice.inFlight} />
            </div>
          </Plain>
        ) : null}
        {slice.comingUp.length > 0 ? (
          <Plain title="Coming up">
            <ul className="lb-panel lb-plain">
              {slice.comingUp.map((item, index) => (
                <li key={index}>
                  {clip(item.title, BOARD_LIMITS.comingUp.title)}
                  {item.after ? <span className="lb-muted"> · after {clip(item.after, BOARD_LIMITS.comingUp.after)}</span> : null}
                  {item.eta ? <span className="lb-muted"> · {clip(item.eta, BOARD_LIMITS.comingUp.eta)}</span> : null}
                </li>
              ))}
            </ul>
          </Plain>
        ) : null}
        <p className="lb-note">
          Tapping a button sends its exact phrase to the lead thread as you, so it counts like typing it. The lead still
          reads production approvals back to you before acting.{" "}
          <button type="button" className="lb-linkbtn" onClick={onOpenLeadThread}>
            Open the lead thread
          </button>
        </p>
      </div>
    );
  }

  const stats = board.stats;
  return (
    <div className="lb">
      {board.projects.length > 0 ? <ProjectChips board={board} now={now} onOpen={onOpenProject} /> : null}
      {stats ? (
        <StatsStrip
          items={[
            { label: "Waiting on you", value: board.decisions.length },
            { label: "Merged today", value: stats.prsMerged },
            { label: "Released today", value: stats.releases },
            { label: "Reviews", value: stats.reviewsDone },
            { label: "Open assignments", value: openAssignments(board) },
            ...(loops ? [{ label: "Loops paused or failing", value: loops.attention, onOpen: loops.onOpen }] : []),
          ]}
        />
      ) : null}
      <Launches board={board} launches={board.launches} />
      {board.schema !== 2 ? (
        <>
          <ComingUpSection items={board.comingUp} board={board} />
          <InFlightSection groups={board.inFlight} board={board} />
        </>
      ) : null}
      <p className="lb-note">
        Tapping a button sends its exact phrase to the lead thread as you, so it counts like typing it. The lead still
        reads production approvals back to you before acting.{" "}
        <button type="button" className="lb-linkbtn" onClick={onOpenLeadThread}>
          Open the lead thread
        </button>
      </p>
    </div>
  );
}

export function ActivityDrawerBody({
  board,
  projectId,
  now,
  handlers,
}: {
  board: Board;
  projectId: string | null;
  now: number;
  handlers: DecisionHandlers;
}) {
  const slice = projectId ? projectSlice(board, projectId) : null;
  const events = slice ? slice.recent : board.recent;
  return (
    <div className="lb">
      {/* Done items name no project, so the board-wide completions show only outside a project (TYP-9146). */}
      {slice ? null : <DoneStrip items={doneToday(board, now)} />}
      {board.schema === 2 || events.length > 0 ? (
        <RecentFeed board={board} events={events} now={now} projectFilter={projectId === null} handlers={handlers} />
      ) : null}
    </div>
  );
}

/* ---------- Pages ---------- */

export function HomeView({
  board,
  now,
  handlers,
  onOpenProject,
  loops,
}: {
  board: Board;
  now: number;
  handlers: DecisionHandlers;
  onOpenProject(id: string): void;
  /** Paused plus failing loops (null: not read yet), and the link to the Loops page. Absent in the side panel. */
  loops?: { attention: number | null; onOpen(): void };
}) {
  const stats = board.stats;
  return (
    <>
      {board.projects.length > 0 ? <ProjectChips board={board} now={now} onOpen={onOpenProject} /> : null}
      {stats ? (
        <StatsStrip
          items={[
            { label: "Waiting on you", value: board.decisions.length },
            { label: "Merged today", value: stats.prsMerged },
            { label: "Released today", value: stats.releases },
            { label: "Reviews", value: stats.reviewsDone },
            { label: "Open assignments", value: openAssignments(board) },
            ...(loops ? [{ label: "Loops paused or failing", value: loops.attention, onOpen: loops.onOpen }] : []),
          ]}
        />
      ) : null}
      <Launches board={board} launches={board.launches} />
      <NeedsYou board={board} decisions={board.decisions} now={now} showProject={board.schema === 2} handlers={handlers} />
      {board.schema === 2 ? (
        <RecentFeed board={board} events={board.recent} now={now} projectFilter handlers={handlers} />
      ) : (
        <>
          <ComingUpSection items={board.comingUp} board={board} />
          <InFlightSection groups={board.inFlight} board={board} />
        </>
      )}
      <DoneStrip items={doneToday(board, now)} />
    </>
  );
}

function Plain({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="lb">
      <h3 className="lb-sec">{title}</h3>
      {children}
    </section>
  );
}

export function ProjectView({
  board,
  id,
  now,
  handlers,
  onHome,
}: {
  board: Board;
  id: string;
  now: number;
  handlers: DecisionHandlers;
  onHome(): void;
}) {
  const slice = projectSlice(board, id);
  const project: Project | null = slice.project;
  const name = project?.name ?? id;
  return (
    <>
      <div className="lb-proj-top">
        <button type="button" className="lb-back" onClick={onHome}>
          <Glyph name="back" />
          All projects
        </button>
        <h3 className="lb-proj-name">
          <BoardLink href={project?.link ?? null}>{clip(name, BOARD_LIMITS.project.name)}</BoardLink>
        </h3>
        {project === null ? <p className="lb-muted">The board does not list this project.</p> : null}
      </div>
      <StatsStrip
        items={[
          { label: "Waiting on you", value: slice.decisions.length },
          { label: "In flight", value: slice.inFlight.length },
          { label: "Merged today", value: slice.stats?.prsMerged ?? project?.mergedToday ?? null },
          { label: "Released today", value: slice.stats?.releases ?? null },
        ]}
      />
      <NeedsYou board={board} decisions={slice.decisions} now={now} showProject={false} handlers={handlers} />
      <Launches board={board} launches={slice.launches} />
      {slice.inFlight.length > 0 ? (
        <Plain title="In flight">
          <div className="lb-panel">
            <InFlightItems items={slice.inFlight} />
          </div>
        </Plain>
      ) : null}
      {slice.comingUp.length > 0 ? (
        <Plain title="Coming up">
          <ul className="lb-panel lb-plain">
            {slice.comingUp.map((item, index) => (
              <li key={index}>
                {clip(item.title, BOARD_LIMITS.comingUp.title)}
                {item.after ? <span className="lb-muted"> · after {clip(item.after, BOARD_LIMITS.comingUp.after)}</span> : null}
                {item.eta ? <span className="lb-muted"> · {clip(item.eta, BOARD_LIMITS.comingUp.eta)}</span> : null}
              </li>
            ))}
          </ul>
        </Plain>
      ) : null}
      <RecentFeed board={board} events={slice.recent} now={now} projectFilter={false} handlers={handlers} />
    </>
  );
}
