import { useEffect, useId, useMemo, useRef } from "react";
import { BOARD_LIMITS, clip, needsConfirmation, type Board, type Decision } from "@/lib/board";
import { formatAgo } from "@/lib/freshness";
import { completedItems, projectName } from "@/lib/views";
import { BoardLink } from "./board-link";
import { Glyph } from "./glyphs";
import type { SentMark } from "./use-sent";
import "./decision-stack.css";

const groups = [
  { key: "urgent", label: "Urgent", icon: "alert", hint: "Decisions that require confirmation" },
  { key: "pending", label: "Pending", icon: "clock", hint: "Other decisions waiting for your answer" },
  { key: "progress", label: "In progress", icon: "progress", hint: "Answered, awaiting Lead" },
  { key: "completed", label: "Completed", icon: "check", hint: "Outcomes recorded on the board" },
] as const;

export type StackGroup = typeof groups[number]["key"];

export function DecisionStack({
  board, project, now, waiting, progress, current, expanded, setExpanded, collapsed, onToggleCard, onPick,
}: {
  board: Board;
  project: string | null;
  now: number;
  waiting: Decision[];
  progress: { decision: Decision; mark: SentMark }[];
  current: Decision | null;
  expanded: StackGroup | null;
  setExpanded(group: StackGroup | null): void;
  collapsed: boolean;
  onToggleCard(): void;
  onPick(decision: Decision): void;
}) {
  const panelId = useId();
  const toggles = useRef<HTMLDivElement>(null);
  const completed = useMemo(() => completedItems(board, project), [board, project]);
  const lists = {
    urgent: waiting.filter(needsConfirmation),
    pending: waiting.filter(d => !needsConfirmation(d)),
    progress,
    completed,
  };
  const open = expanded && lists[expanded].length > 0 ? expanded : null;
  // A refresh can empty the open list. Release the shortcut lock as well.
  useEffect(() => {
    if (expanded && !open) setExpanded(null);
  }, [expanded, open, setExpanded]);
  const projectLabel = (id?: string | null) => project === null && id ? projectName(board, id) : null;
  if (!waiting.length && !progress.length && !completed.length) return null;

  return <div className="lb-stack" onKeyDown={event => {
    if (event.key === "Escape" && open) {
      event.stopPropagation();
      toggles.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus();
      setExpanded(null);
    }
  }}>
    <div className="lb-stack-bar" ref={toggles} role="group" aria-label="Decision status">
      {groups.map(({ key, label, icon, hint }) => {
        const count = lists[key].length;
        return <button type="button" key={key} data-group={key} title={hint}
          aria-label={label + " " + count} aria-expanded={open === key}
          aria-controls={open === key ? panelId : undefined} disabled={!count}
          onClick={() => setExpanded(open === key ? null : key)}>
          <Glyph name={icon} />
          {label}
          <strong>{count}</strong>
        </button>;
      })}
      {current && <button type="button" className="lb-stack-fold" aria-expanded={!collapsed}
        aria-label={collapsed ? "Show decision card" : "Collapse decision card"}
        title={collapsed ? "Show decision card" : "Collapse decision card"} onClick={onToggleCard}>
        <Glyph name="chevron" />
      </button>}
    </div>
    {open && <div className="lb-stack-list" role="region" id={panelId} data-group={open}
      key={open} data-testid={"stack-" + open} aria-label={groups.find(g => g.key === open)?.hint}>
      {open === "urgent" && <div className="lb-stack-note">These decisions require confirmation.</div>}
      {open === "progress" && <div className="lb-stack-note">Waiting for Lead to close these decisions.</div>}
      {open === "completed" ? completed.map((item, index) =>
        <div className="lb-stack-row" key={index}>
          <BoardLink href={item.link}>{clip(item.text, BOARD_LIMITS.done.text)}</BoardLink>
          <small>{[projectLabel(item.project), item.at && formatAgo(item.at, now)].filter(Boolean).join(" · ")}</small>
        </div>
      ) : open === "progress" ? progress.map(({ decision, mark }) =>
        <div className="lb-stack-row" key={decision.id}>
          <span>{clip(decision.title, BOARD_LIMITS.decision.title)}</span>
          <small>{[projectLabel(decision.project), mark.delivery === "queued" ? "Queued for Lead" :
            mark.delivery === "sent" ? "Sent to Lead" : "Answered",
            formatAgo(new Date(mark.sentAt).toISOString(), now)].filter(Boolean).join(" · ")}</small>
          <span className="lb-phrase" data-testid="sent-phrase">{mark.phrase}</span>
        </div>
      ) : lists[open].map(decision =>
        <button type="button" className="lb-stack-row" key={decision.id}
          aria-current={!collapsed && current === decision} onClick={() => onPick(decision)}>
          <span>{clip(decision.title, BOARD_LIMITS.decision.title)}</span>
          <small>{[projectLabel(decision.project), decision.createdAt && formatAgo(decision.createdAt, now)].filter(Boolean).join(" · ")}</small>
        </button>
      )}
    </div>}
  </div>;
}
