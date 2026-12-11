// The Loops page's data: loops.json (written beside board.json by `factory
// loops snapshot`), parsed once here. Everything after parseLoops is typed.
import { z } from "zod";
import { ageMs } from "./board";
import { formatAgo } from "./freshness";
import { losAngelesDay } from "./views";

const iso = z.iso.datetime();
const short = z.string().max(120).nullable();
const isoOrNull = iso.nullable();

const loopSchema = z.object({
  id: z.string().max(120),
  name: z.string().min(1).max(60),
  machine: z.object({ hostId: z.string(), name: z.string() }),
  kind: z.enum(["automation", "timer", "launchd"]),
  priority: z.enum(["P1", "P2", "P3", "P4"]),
  schedule: z.object({ words: z.string(), everySeconds: z.number().int().nullable() }),
  state: z.enum(["failing", "paused", "running", "healthy", "unknown"]),
  reason: short,
  lastRun: z
    .object({ at: isoOrNull, result: z.enum(["ok", "failed", "skipped", "running", "unknown"]) })
    .nullable(),
  nextRun: z.object({ at: isoOrNull, status: z.enum(["scheduled", "after-current-run", "none", "unknown"]) }),
  week: z
    .object({
      runs: z.number().int().min(0),
      failed: z.number().int().min(0),
      summary: z.string().nullable(),
    })
    .nullable(),
  review: z.object({ state: z.enum(["done", "needs-you"]), reason: short }).nullable(),
  actions: z.array(z.enum(["resume", "fix"])),
});

const loopsSchema = z.object({
  schema: z.literal(1),
  generatedAt: iso,
  staleAfterSeconds: z.number().int().min(120),
  week: z.object({ from: iso, to: iso }),
  loops: z.array(loopSchema).max(200),
});

export type Loop = z.infer<typeof loopSchema>;
export type LoopsFile = z.infer<typeof loopsSchema>;
export type LoopAction = Loop["actions"][number];

export type LoopsParse = { ok: true; value: LoopsFile } | { ok: false; error: string };

export function parseLoops(content: string): LoopsParse {
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    return { ok: false, error: "Can't read loops.json: it is not valid JSON." };
  }
  const parsed = loopsSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? issue.path.join(".") : "file";
    return { ok: false, error: `Can't read loops.json: invalid at ${where}: ${issue?.message ?? "unknown"}.` };
  }
  return { ok: true, value: parsed.data };
}

/** The chat phrase a Resume or Fix button sends to the lead thread. */
export function loopPhrase(action: LoopAction, loop: Pick<Loop, "id">): string {
  return `loops: ${action} ${loop.id}`;
}

/** What a sent Resume or Fix was about: it stops counting once the state, last run or reason changes. */
export function loopFingerprint(loop: Loop): string {
  return [loop.state, loop.lastRun?.at, loop.reason].join("|");
}

/** What a Looks good vouched for: Done rows stay cleared all day; a needs-you row asks again if its state or reason changes. */
function reviewFingerprint(loop: Loop): string {
  return loop.review?.state === "needs-you" ? ["needs", loop.state, loop.reason].join("|") : "done";
}

function byPriorityThenName(a: Loop, b: Loop): number {
  return a.priority.localeCompare(b.priority) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

/** A one-shot that has run, whatever its result: it leaves the Loops page and shows in Review only for the week it ran. */
function isFinishedOneShot(loop: Loop): boolean {
  return loop.schedule.everySeconds === null && loop.nextRun.status === "none";
}

export interface LoopGroups {
  attention: Loop[];
  running: Loop[];
  unknown: Loop[];
  healthy: Loop[];
}

/**
 * Paused or failing, then Running, then Unknown, then Healthy; each sorted P1 to P4,
 * then by name. Only a loop the snapshot calls healthy lands in Healthy.
 */
export function groupLoops(file: LoopsFile): LoopGroups {
  const groups: LoopGroups = { attention: [], running: [], unknown: [], healthy: [] };
  for (const loop of file.loops) {
    if (isFinishedOneShot(loop)) continue;
    if (loop.state === "failing" || loop.state === "paused") groups.attention.push(loop);
    else if (loop.state === "running") groups.running.push(loop);
    else if (loop.state === "unknown") groups.unknown.push(loop);
    else groups.healthy.push(loop);
  }
  for (const list of Object.values(groups)) list.sort(byPriorityThenName);
  return groups;
}

/** Paused plus failing: the Home stat. Unknown is its own group and never counts as healthy. */
export function attentionCount(file: LoopsFile): number {
  return groupLoops(file).attention.length;
}

export interface LoopsFreshness {
  label: string;
  stale: boolean;
  /** "26 min ago"; null when generatedAt is unusable. */
  ago: string | null;
}

/** Stale past staleAfterSeconds, or when the time is unusable (same rule as the board's checkedAt). */
export function loopsFreshness(file: LoopsFile, now: number): LoopsFreshness {
  const age = ageMs(file.generatedAt, now);
  const ago = formatAgo(file.generatedAt, now);
  return {
    label: ago ? `checked ${ago}` : "check time unknown",
    stale: age === null || age > file.staleAfterSeconds * 1000,
    ago,
  };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Nov 3–10" or "Oct 28–Nov 3", in Los Angeles time like the rest of the board. */
export function windowLabel(file: LoopsFile): string {
  const part = (at: string) => {
    const [, month, day] = losAngelesDay(Date.parse(at)).split("-").map(Number);
    return { month: MONTHS[month! - 1], day };
  };
  const from = part(file.week.from);
  const to = part(file.week.to);
  return from.month === to.month ? `${from.month} ${from.day}–${to.day}` : `${from.month} ${from.day}–${to.month} ${to.day}`;
}

export interface ReviewRow {
  loop: Loop;
  /** The local "Looks good" key: loop id at the window's end, so a later snapshot asks again. */
  key: string;
  /** Marked with the key; a clear only counts while this still matches. */
  fingerprint: string;
  line: string;
}

export interface Review {
  needs: ReviewRow[];
  done: ReviewRow[];
  /** Every row's key and fingerprint in this window, cleared or not. */
  keys: Map<string, string>;
}

function runsText(week: NonNullable<Loop["week"]>): string {
  const runs = `${week.runs.toLocaleString("en-US")} run${week.runs === 1 ? "" : "s"}`;
  return week.failed > 0 ? `${runs}, ${week.failed} failed` : runs;
}

/**
 * One rolling window. A finished one-shot stays only in the window it ran;
 * rows already marked "Looks good" (by key) are left out.
 */
export function reviewRows(file: LoopsFile, cleared: ReadonlyMap<string, string>): Review {
  const from = Date.parse(file.week.from);
  const to = Date.parse(file.week.to);
  const day = losAngelesDay(to);
  const review: Review = { needs: [], done: [], keys: new Map() };
  for (const loop of [...file.loops].sort(byPriorityThenName)) {
    if (loop.review === null) continue;
    if (isFinishedOneShot(loop)) {
      const ranAt = loop.lastRun?.at ? Date.parse(loop.lastRun.at) : Number.NaN;
      if (!(ranAt >= from && ranAt <= to)) continue;
    }
    const key = `${loop.id}@${day}`;
    const fingerprint = reviewFingerprint(loop);
    review.keys.set(key, fingerprint);
    if (cleared.get(key) === fingerprint) continue;
    const line = [loop.review.reason, loop.week?.summary, loop.week && runsText(loop.week)].filter(Boolean).join(" · ");
    (loop.review.state === "needs-you" ? review.needs : review.done).push({ loop, key, fingerprint, line });
  }
  return review;
}

const LAST_RUN_PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  weekday: "short",
  hour: "numeric",
  minute: "2-digit",
  hourCycle: "h23",
});

/** "started just now", "9 min ago", or "Sun 2:01" (Pacific) once older than a day; null when unknown. */
export function lastRunText(lastRun: NonNullable<Loop["lastRun"]>, now: number): string | null {
  if (lastRun.at === null) return null;
  const ago = formatAgo(lastRun.at, now);
  if (ago === null) return null;
  if (lastRun.result === "running") return `started ${ago}`;
  if (!ago.endsWith(" d ago")) return ago;
  const part = Object.fromEntries(LAST_RUN_PARTS.formatToParts(Date.parse(lastRun.at)).map((p) => [p.type, p.value]));
  return `${part.weekday} ${Number(part.hour)}:${part.minute}`;
}
