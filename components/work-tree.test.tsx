// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import fixture from "../fixtures/board-v2.json";
import { parseBoard, type Board } from "../lib/board";
import { WorkTree, workRows } from "./work-tree";

const LEAD = "thr_lead1";
const navigate = { toThread: vi.fn(), openUrl: vi.fn(() => true), experimental_openFilePreview: vi.fn() };
const listRunning = vi.fn();
const experimental_listAncestors = vi.fn();
const resolveMentions = vi.fn();
const sdk = { threads: { listRunning, experimental_listAncestors, resolveMentions } };
vi.mock("@get-bb/plugin-sdk/app", () => ({ useSdk: () => sdk, useBbNavigate: () => navigate }));

function board(): Board {
  const parsed = parseBoard(JSON.stringify(fixture));
  if (!parsed.ok) throw new Error(parsed.error);
  return { ...parsed.board, inFlight: [
    { project: "demo", items: [
      { text: "DEMO-1: Intake running", state: "ok", link: "thread:thr_direct1" },
      { text: "DEMO-1: Duplicate running", state: "ok", link: "thread:thr_direct1" },
      { text: "DEMO-2: Approval needs a decision", state: "wait", link: "thread:thr_wait1" },
      { text: "DEMO-3: Review blocked", state: "blocked", link: null },
    ] },
    { project: "factory", items: [{ text: "FACT-1: Build running", state: "ok", link: "thread:thr_factory1" }] },
  ] };
}

function live(running: string[], descendants: string[] = [], labels: Record<string, string> = {}) {
  return { running: new Set(running), descendants, labels: new Map(Object.entries(labels)) };
}

beforeEach(() => {
  listRunning.mockReset().mockResolvedValue([]);
  experimental_listAncestors.mockReset().mockResolvedValue({ threads: [{ threadId: "thr_direct1", ancestorIds: [] }] });
  resolveMentions.mockReset().mockResolvedValue([]);
  navigate.toThread.mockReset();
});
afterEach(cleanup);

it("deduplicates board links, includes direct and nested running descendants, and shows other running workspace threads", () => {
  const rows = workRows(board(), null, LEAD, live(
    [LEAD, "thr_direct1", "thr_nested1", "thr_unrelated1"],
    ["thr_direct1", "thr_nested1"],
    { thr_direct1: "Intake implementation", thr_nested1: "Nested review" },
  ));
  expect(rows.filter(row => row.id === "thr_direct1")).toHaveLength(1);
  expect(rows.find(row => row.id === "thr_direct1")).toMatchObject({ state: "working", text: "DEMO-1 · Intake implementation" });
  expect(rows.find(row => row.id === "thr_nested1")).toMatchObject({ state: "working", project: "Lead", text: "Nested review" });
  expect(rows.some(row => row.id === LEAD)).toBe(false);
  expect(rows.find(row => row.id === "thr_unrelated1")).toMatchObject({ state: "working", project: "Workspace" });
  expect(rows.filter(row => row.state === "working")).toHaveLength(3);
});

it("does not infer live activity from a stale or absent snapshot and scopes board rows to a project", () => {
  const all = workRows(board(), null, LEAD, null);
  expect(all.every(row => row.state !== "working")).toBe(true);
  expect(all.find(row => row.id === "thr_direct1")?.state).toBe("open");
  expect(all.find(row => row.id === "thr_wait1")?.state).toBe("waiting");
  expect(all.some(row => row.state === "blocked")).toBe(true);
  const scoped = workRows(board(), "demo", LEAD, live(["thr_direct1", "thr_factory1", "thr_nested1"], ["thr_nested1"]));
  expect(scoped.some(row => row.id === "thr_factory1" || row.id === "thr_nested1")).toBe(false);
  expect(scoped.find(row => row.id === "thr_direct1")?.project).toBe("Demo clinic");
});

it("shows only live workers inline, expands board states, and updates when the SDK changes", async () => {
  listRunning.mockResolvedValueOnce([{ id: LEAD }, { id: "thr_direct1" }, { id: "thr_unrelated1" }]);
  experimental_listAncestors.mockResolvedValue({ threads: [{ threadId: "thr_direct1", ancestorIds: [LEAD] }] });
  resolveMentions.mockResolvedValue([{ threadId: "thr_direct1", label: "Intake implementation" }]);
  const slot = render(<WorkTree board={board()} project={null} lead={LEAD} pending={null} stale={true} now={Date.parse(fixture.checkedAt)} />);
  const section = slot.getByRole("region", { name: "Factory activity" });
  await waitFor(() => expect(within(section).getByText("3 sessions running")).toBeTruthy());
  expect(within(section).getByText("Lead working")).toBeTruthy();
  expect(within(section).getByText("Lead working").getAttribute("data-busy")).toBe("true");
  await waitFor(() => expect(within(section).getByText("DEMO-1 · Intake implementation")).toBeTruthy());
  const signals = within(section).getAllByRole("img", { name: "Running" });
  expect(signals).toHaveLength(2);
  expect(signals.every(signal => signal.closest('.lb-work-row')?.getAttribute('data-state') === 'working')).toBe(true);
  expect(signals.every(signal => signal.querySelectorAll('i').length === 3)).toBe(true);
  expect(within(section).queryByText("FACT-1: Build")).toBeNull();
  expect(within(section).queryByText(/Last board snapshot/)).toBeNull();
  const toggle = within(section).getByRole("button", { name: /Lead working/ });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(within(section).getByText(/Last board snapshot/)).toBeTruthy();
  expect(within(section).getByText("FACT-1: Build")).toBeTruthy();
  listRunning.mockResolvedValue([]);
  document.dispatchEvent(new Event("visibilitychange"));
  slot.rerender(<WorkTree board={board()} project={null} lead={LEAD} pending={false} stale={false} now={Date.parse(fixture.checkedAt)} />);
  await waitFor(() => expect(within(section).getByText("No active sessions")).toBeTruthy());
  expect(within(section).getByText("Lead ready")).toBeTruthy();
  expect(within(section).getByText("Lead ready").getAttribute("data-busy")).toBe("false");
  expect(within(section).queryAllByRole("img", { name: "Running" })).toHaveLength(0);
  expect(within(section).queryByText(/Last board snapshot/)).toBeNull();
});

it("animates only live indicators and leaves varied static bars for reduced motion", () => {
  const css = readFileSync("components/work-tree.css", "utf8");
  expect(css).toMatch(/prefers-reduced-motion:\s*no-preference[\s\S]*?lb-work-lead\[data-busy="true"\] i\s*\{\s*animation:\s*lb-beacon/);
  expect(css).toMatch(/prefers-reduced-motion:\s*no-preference[\s\S]*?lb-work-row\[data-state="working"\] \.lb-work-signal i\s*\{[\s\S]*?animation:\s*lb-signal/);
  expect(css).toMatch(/\.lb-work-signal i:nth-child\(2\)\s*\{\s*height:\s*11px/);
  expect(css).toMatch(/\.lb-work-signal i:last-child\s*\{\s*height:\s*7px/);
});

it("shows Lead activity from BB pending status while live session data is unavailable", async () => {
  listRunning.mockRejectedValue(new Error("offline"));
  const slot = render(<WorkTree board={board()} project={null} lead={LEAD} pending={true} stale={false} now={Date.parse(fixture.checkedAt)} />);
  await slot.findByText("Agent status unavailable");
  expect(slot.getByText("Lead working").getAttribute("data-busy")).toBe("true");
  expect(slot.queryAllByRole("img", { name: "Running" })).toHaveLength(0);
});

it("keeps board assignments visible when live reads fail and opens a thread through BB navigation", async () => {
  listRunning.mockRejectedValue(new Error("offline"));
  const slot = render(<WorkTree board={board()} project="demo" lead={LEAD} pending={null} stale={true} now={Date.parse(fixture.checkedAt)} />);
  const section = slot.getByRole("region", { name: "Factory activity" });
  await waitFor(() => expect(within(section).getByText("Agent status unavailable")).toBeTruthy());
  fireEvent.click(within(section).getByRole("button", { name: /Agent status unavailable/ }));
  expect(within(section).getByText("DEMO-1: Intake")).toBeTruthy();
  expect(within(section).queryByText("FACT-1: Build")).toBeNull();
  fireEvent.click(within(section).getByRole("button", { name: "DEMO-1: Intake" }));
  expect(navigate.toThread).toHaveBeenCalledWith("thr_direct1");
});

it("keeps every active session visible when labels need multiple batches", async () => {
  listRunning.mockResolvedValue(Array.from({ length: 27 }, (_, i) => ({ id: "thr_session" + i })));
  resolveMentions.mockImplementation(async ({threadIds}: {threadIds: string[]}) => threadIds.map(threadId => ({ threadId, label: "Task " + threadId.slice(11) })));
  const slot = render(<WorkTree board={board()} project={null} lead={LEAD} pending={null} stale={false} now={Date.parse(fixture.checkedAt)} />);
  await slot.findByText("27 sessions running");
  const last = await slot.findByText("Task 26");
  expect(resolveMentions).toHaveBeenCalledTimes(2);
  expect(slot.container.querySelectorAll(".lb-work-nodes i")).toHaveLength(27);
  fireEvent.click(last);
  expect(navigate.toThread).toHaveBeenCalledWith("thr_session26");
});

it("strips factory creation tokens and duplicate issue keys from live labels only", async () => {
  listRunning.mockResolvedValue([{ id: "thr_direct1" }, { id: "thr_other" }]);
  resolveMentions.mockResolvedValue([
    { threadId: "thr_direct1", label: "DEMO-1 DEMO-1 Intake implementation [factory-create:0123456789abcdef0123456789abcdef]" },
    { threadId: "thr_other", label: "Naming choices [design]" },
  ]);
  const slot = render(<WorkTree board={board()} project={null} lead={LEAD} pending={null} stale={false} now={Date.parse(fixture.checkedAt)} />);
  const task = await slot.findByText("DEMO-1 · Intake implementation");
  expect(slot.getByText("Naming choices [design]")).toBeTruthy();
  expect(slot.container.innerHTML).not.toContain("factory-create:");
  fireEvent.click(task);
  expect(navigate.toThread).toHaveBeenCalledWith("thr_direct1");
});

it("scopes milestones to exact thread links or a unique project and task key", () => {
  const current = board();
  const now = Date.parse(fixture.checkedAt);
  current.recent = [
    { at: "2026-10-20T16:55:00.000Z", project: "factory", kind: "reviewed", text: "FACT-2: review completed", link: "thread:thr_direct1" },
    { at: "2026-10-20T16:54:00.000Z", project: "demo", kind: "started", text: "DEMO-1: implementation started", link: null },
    { at: "2026-10-20T16:53:00.000Z", project: "demo", kind: "done", text: "DEMO-12: unrelated work", link: null },
    { at: "2026-10-20T16:52:00.000Z", project: "factory", kind: "done", text: "DEMO-1: another project's work", link: null },
  ];
  const rows = workRows(current, null, LEAD, live(["thr_direct1", "thr_factory1"]), now);
  expect(rows.find(row => row.id === "thr_direct1")?.milestone?.text).toBe("FACT-2: review completed");
  expect(rows.find(row => row.id === "thr_factory1")?.milestone).toBeUndefined();
  current.recent.shift();
  current.recent.unshift({ at: "2026-10-20T16:56:00.000Z", project: "demo", kind: "done",
    text: "DEMO-1: different thread", link: "thread:thr_other" });
  expect(rows.find(row => row.id === "thr_direct1")?.milestone?.source).toBe("thread");
  const exactTask = workRows(current, null, LEAD, live(["thr_direct1"]), now);
  expect(exactTask.find(row => row.id === "thr_direct1")?.milestone?.source).toBe("task");
  expect(exactTask.find(row => row.id === "thr_direct1")?.milestone?.text).toBe("DEMO-1: implementation started");
  current.inFlight[0]!.items.push({ text: "DEMO-1: another active assignment", state: "ok", link: "thread:thr_other" });
  expect(workRows(current, null, LEAD, live(["thr_direct1", "thr_other"]), now)
    .find(row => row.id === "thr_direct1")?.milestone).toBeUndefined();
});

it("ignores stale, future, and unrelated milestones while showing an exact Lead milestone", async () => {
  const current = board();
  const now = Date.parse(fixture.checkedAt);
  current.recent = [
    { at: "2026-10-20T17:05:00.000Z", project: "demo", kind: "started", text: "DEMO-1: future work", link: "thread:thr_direct1" },
    { at: "2026-10-01T16:50:00.000Z", project: "demo", kind: "done", text: "DEMO-1: old work", link: null },
    { at: "2026-10-20T16:56:00.000Z", project: "factory", kind: "reviewed", text: "Lead checked the board", link: `thread:${LEAD}` },
    { at: "2026-10-20T16:55:00.000Z", project: "demo", kind: "done", text: "Unrelated completion", link: null },
  ];
  expect(workRows(current, null, LEAD, live(["thr_direct1"]), now)
    .find(row => row.id === "thr_direct1")?.milestone).toBeUndefined();
  listRunning.mockResolvedValue([{ id: LEAD }, { id: "thr_direct1" }]);
  const slot = render(<WorkTree board={current} project={null} lead={LEAD} pending={null} stale={false} now={now} />);
  const lead = await slot.findByTestId("lead-milestone");
  expect(lead.textContent).toContain("Lead checked the board");
  expect(lead.textContent).toContain("2 min ago");
  expect(slot.queryByTestId("session-milestone")).toBeNull();
  expect(slot.getByText("2 sessions running")).toBeTruthy();
});

it("shows a scoped worker milestone and age without adding another running count", async () => {
  const current = board();
  const now = Date.parse(fixture.checkedAt);
  current.recent = [{ at: "2026-10-20T16:54:00.000Z", project: "demo", kind: "reviewed",
    text: "DEMO-1: first review complete", link: "thread:thr_direct1" }];
  listRunning.mockResolvedValue([{ id: "thr_direct1" }]);
  const slot = render(<WorkTree board={current} project={null} lead={LEAD} pending={false} stale={false} now={now} />);
  const milestone = await slot.findByTestId("session-milestone");
  expect(milestone.textContent).toContain("DEMO-1: first review complete");
  expect(milestone.textContent).toContain("4 min ago");
  expect(slot.getByText("1 session running")).toBeTruthy();
  expect(slot.queryByTestId("lead-milestone")).toBeNull();
});
