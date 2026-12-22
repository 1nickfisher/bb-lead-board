// @vitest-environment jsdom
import { act, fireEvent, render, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useLeadConversation } from "./lead-conversation";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";

const preview = (node: ReactNode) => new DOMParser().parseFromString(renderToStaticMarkup(node), "text/html").body;

const send = vi.fn();
const timeline = vi.fn();
const queue = vi.fn();
const queueSend = vi.fn();
const listeners = new Map<string, () => void>();
let subscriptionFails = false;
const sdk = { threads: { send, timeline, queuedMessages: { list: queue, send: queueSend } }, subscribe: ({ event, callback }: { event: string; callback: () => void }) => { if (subscriptionFails) throw new Error("realtime unavailable"); listeners.set(event, callback); return () => listeners.delete(event); } };
vi.mock("@get-bb/plugin-sdk/app", () => ({ useSdk: () => sdk, experimental_usePluginId: () => "lead-board", useBbNavigate: () => ({ toThread: vi.fn() }) }));

const user = (id: string, turnId: string, sourceSeqStart: number, text: string, initiator = "user") => ({ id, kind: "conversation", role: "user", text, turnId, sourceSeqStart, initiator, senderThreadId: null, systemMessageKind: "unlabeled", turnRequest: { kind: "message", status: "accepted" }, mentions: [] });
const answer = (id: string, turnId: string, sourceSeqStart: number, text: string) => ({ id, kind: "conversation", role: "assistant", text, turnId, sourceSeqStart });

beforeEach(() => { send.mockReset(); timeline.mockReset(); queue.mockReset(); queueSend.mockReset(); listeners.clear(); subscriptionFails = false; queue.mockResolvedValue([]); });

it("steers a new push while normal Send still queues if active", async () => {
  timeline.mockResolvedValue({ rows: [] });
  send.mockResolvedValue({ delivery: "sent", ok: true });
  const { result } = renderHook(() => useLeadConversation("thr_lead1", true));
  await act(async () => { await result.current.send("Normal"); });
  await act(async () => { expect(await result.current.push("Immediate")).toBe("sent"); });
  expect(send.mock.calls.map(([args]) => args.mode)).toEqual(["queue-if-active", "steer-if-active"]);
  expect(send).toHaveBeenCalledTimes(2);
});

it("promotes only the selected board queue row, without sending a second copy", async () => {
  timeline.mockResolvedValue({ rows: [] });
  const row = { id: "q-board", state: "queued", originPluginId: "lead-board", initiator: "user", senderThreadId: null, content: [{ type: "text", text: "Queued board request" }] };
  queue.mockResolvedValue([row, { ...row, id: "q-other", originPluginId: "another" }]);
  queueSend.mockResolvedValue({ delivery: "sent", ok: true });
  function View() { const conversation = useLeadConversation("thr_lead1", true); return <>{conversation.timeline}</>; }
  const slot = render(<View />);
  await waitFor(() => expect(slot.getByText("Queued board request")).toBeTruthy());
  fireEvent.click(slot.getByRole("button", { name: "Push now" }));
  await waitFor(() => expect(queueSend).toHaveBeenCalledWith({ threadId: "thr_lead1", queuedMessageId: "q-board", mode: "steer" }));
  expect(send).not.toHaveBeenCalled();
  expect(queueSend).toHaveBeenCalledTimes(1);
});

it("does nothing while disabled", async () => {
  const { result } = renderHook(() => useLeadConversation("thr_lead1", false));
  expect(timeline).not.toHaveBeenCalled();
  expect(listeners.size).toBe(0);
  await expect(result.current.send("hello")).rejects.toThrow("unavailable");
  expect(send).not.toHaveBeenCalled();
});

it("shows only intentional user messages and completed replies from the same turn", async () => {
  timeline.mockResolvedValue({ rows: [user("u1", "t1", 1, "Question"), user("automation", "t2", 2, "background", "system"), answer("a2", "t2", 3, "wrong reply"), { kind: "turn", turnId: "t2", status: "completed" }, answer("a1", "t1", 4, "Right reply"), { kind: "turn", turnId: "t1", status: "completed" }] });
  const { result } = renderHook(() => useLeadConversation("thr_lead1", true));
  await waitFor(() => expect(result.current.hasMessages).toBe(true));
  expect(preview(result.current.timeline).textContent).toContain("Question");
  expect(preview(result.current.timeline).textContent).toContain("Right reply");
  expect(preview(result.current.timeline).textContent).not.toContain("wrong reply");
  expect(timeline).toHaveBeenCalledWith(expect.objectContaining({ segmentLimit: "8" }));
});

it("keeps accepted queue receipt separate from delivery and never resends on refresh", async () => {
  timeline.mockResolvedValue({ rows: [] });
  send.mockResolvedValue({ delivery: "queued", ok: true, queuedMessage: { id: "q1" } });
  queue.mockResolvedValue([{ id: "q1" }]);
  const { result } = renderHook(() => useLeadConversation("thr_lead1", true));
  await act(async () => { await result.current.send("Hello lead"); });
  await waitFor(() => expect(preview(result.current.timeline).textContent).toContain("Queued for the lead"));
  act(() => listeners.get("thread:changed")?.());
  await waitFor(() => expect(timeline.mock.calls.length).toBeGreaterThan(1));
  expect(send).toHaveBeenCalledTimes(1);
});

it("marks a failed request uncertain without an automatic retry", async () => {
  timeline.mockResolvedValue({ rows: [] });
  send.mockRejectedValue(new Error("connection lost"));
  const { result } = renderHook(() => useLeadConversation("thr_lead1", true));
  await act(async () => { await expect(result.current.send("Hello lead")).rejects.toThrow("connection lost"); });
  expect(preview(result.current.timeline).textContent).toContain("Delivery unconfirmed");
  expect(send).toHaveBeenCalledTimes(1);
});

it("hides scheduled posts without attributing their shared reply to a person", async () => {
  timeline.mockResolvedValue({ rows: [
    user("a", "t1", 1, "[bb automation due:auto_test]\n\nCheck status"),
    user("u", "t1", 2, "What's next?"),
    answer("a1", "t1", 3, "Scheduled reply"),
    { kind: "turn", turnId: "t1", status: "completed" },
    user("b", "t2", 4, "weekly security review: sample report attached to SAMPLE-1"),
    user("c", "t3", 5, "red CI: sample job\nhttps://example.org/run/1"),
    user("d", "t4", 6, "[bb message from thread:sample]\n\nStatus update"),
    user("e", "t5", 7, "[voice relay] Weekly security review: can we discuss?"),
  ] });
  const { result } = renderHook(() => useLeadConversation("thr_lead1", true));
  await waitFor(() => expect(result.current.hasMessages).toBe(true));
  const view = preview(result.current.timeline);
  expect(Array.from(view.querySelectorAll(".lb-conversation-user"), (n) => n.textContent))
    .toEqual(["What's next?", "[voice relay] Weekly security review: can we discuss?"]);
  expect(view.textContent).not.toContain("Scheduled reply");
  expect(view.querySelectorAll(".lb-conversation-open")).toHaveLength(1);
  expect(view.textContent).not.toContain("Reply pending or unavailable");
});

it("keeps factory dispatches and their replies out of an otherwise human conversation", async () => {
  timeline.mockResolvedValue({ rows: [
    user("job", "t1", 1, "Steer Clyde audit: ROC #12 at 0123456789ab has unrecognized Clyde review 345"),
    answer("result", "t1", 2, "System reply"),
    { kind: "turn", turnId: "t1", status: "completed" },
    user("queue", "t2", 3, "Queue status\nFull report (12 open, 1 not named here): /tmp/expedite-report.txt"),
    user("review", "t3", 4, "Factory review `thr_example` for TEST-1 at `abcdef012345` has missing fields"),
    user("person", "t4", 5, "What did the Clyde audit find?"),
  ] });
  const { result } = renderHook(() => useLeadConversation("thr_lead1", true));
  await waitFor(() => expect(result.current.hasMessages).toBe(true));
  const view = preview(result.current.timeline);
  expect(view.querySelectorAll(".lb-conversation-user")).toHaveLength(1);
  expect(view.textContent).toContain("What did the Clyde audit find?");
  expect(view.textContent).not.toContain("System reply");
});

it("hides combined parked daily and weekly reports even when the CLI tell looks like a user message", async () => {
  const report = "Parked work daily report 2026-12-21T12:00:00Z\nFor the lead\n- Past reviewBy: SAMPLE-1 (2026-12-20T00:00:00Z). Next action: review\n"
    + "- Unknown: SAMPLE-1: check condition: pending\n".repeat(250)
    + "\nParked work weekly digest 2026-W52\nFor the lead\n- SAMPLE-1: needs-decision; 2 renewals; reviewBy 2026-12-20T00:00:00Z; resume when review; next: decide\n";
  timeline.mockResolvedValue({ rows: [
    user("parked", "t1", 1, report),
    answer("automated-reply", "t1", 2, "Report acknowledged"),
    { kind: "turn", turnId: "t1", status: "completed" },
  ] });
  const { result } = renderHook(() => useLeadConversation("thr_lead1", true));
  await waitFor(() => expect(timeline).toHaveBeenCalled());
  expect(result.current.hasMessages).toBe(false);
  expect(preview(result.current.timeline).textContent).not.toContain("Report acknowledged");
});

it("hides a weekly-only report and does not pair a grouped answer with a nearby human request", async () => {
  timeline.mockResolvedValue({ rows: [
    user("weekly", "t1", 1, "Parked work weekly digest 2026-W52\nFor private steward review\n- No park records.\n"),
    user("weekly-with-record", "t2", 2, "Parked work weekly digest 2026-W52\nFor the lead\n- [Needs Nick] SAMPLE-1: needs-decision; 2 renewals; reviewBy 2026-12-20T00:00:00Z; resume when review; next: decide\n"),
    user("human", "t1", 3, "Can we review this together?"),
    answer("grouped-reply", "t1", 4, "Grouped report reply"),
    { kind: "turn", turnId: "t1", status: "completed" },
  ] });
  const { result } = renderHook(() => useLeadConversation("thr_lead1", true));
  await waitFor(() => expect(result.current.hasMessages).toBe(true));
  const view = preview(result.current.timeline);
  expect(Array.from(view.querySelectorAll(".lb-conversation-user"), (node) => node.textContent)).toEqual(["Can we review this together?"]);
  expect(view.textContent).not.toContain("Grouped report reply");
});

it("keeps human discussion and voice messages visible while hiding commands", async () => {
  timeline.mockResolvedValue({ rows: [
    user("question", "t1", 1, "Can you explain the Parked work daily report 2026-12-21T12:00:00Z?"),
    answer("reply", "t1", 2, "Yes, let's review it."),
    { kind: "turn", turnId: "t1", status: "completed" },
    user("near-match", "t2", 3, "Parked work weekly digest 2026-W52\nFor the lead: please summarize it"),
    user("voice", "t3", 4, "[voice relay] Parked work weekly digest 2026-W52\nFor the lead\nWhat changed?"),
    { ...user("command", "t4", 5, "/review"), mentions: [{ resource: { kind: "command" } }] },
    user("header-question", "t5", 6, "Parked work daily report 2026-12-21T12:00:00Z\nFor the lead\nWhat changed?"),
  ] });
  const { result } = renderHook(() => useLeadConversation("thr_lead1", true));
  await waitFor(() => expect(result.current.hasMessages).toBe(true));
  const view = preview(result.current.timeline);
  expect(Array.from(view.querySelectorAll(".lb-conversation-user"), (node) => node.textContent)).toEqual([
    "Can you explain the Parked work daily report 2026-12-21T12:00:00Z?",
    "Parked work weekly digest 2026-W52\nFor the lead: please summarize it",
    "[voice relay] Parked work weekly digest 2026-W52\nFor the lead\nWhat changed?",
    "Parked work daily report 2026-12-21T12:00:00Z\nFor the lead\nWhat changed?",
  ]);
  expect(view.textContent).toContain("Yes, let's review it.");
  expect(view.textContent).not.toContain("/review");
});

it("does not pair a grouped turn answer with either request", async () => {
  timeline.mockResolvedValue({ rows: [user("u1", "t1", 1, "First"), user("u2", "t1", 2, "Second"), answer("a1", "t1", 3, "Combined reply"), { kind: "turn", turnId: "t1", status: "completed" }] });
  const { result } = renderHook(() => useLeadConversation("thr_lead1", true));
  await waitFor(() => expect(result.current.hasMessages).toBe(true));
  const text = preview(result.current.timeline).textContent;
  expect(text).toContain("First");
  expect(text).toContain("Second");
  expect(text).not.toContain("Combined reply");
});

it("recovers a generic plugin queue count without presenting another send as chat", async () => {
  timeline.mockResolvedValue({ rows: [] });
  queue.mockResolvedValue([{ id: "q1", originPluginId: "lead-board", initiator: "user" }]);
  const { result } = renderHook(() => useLeadConversation("thr_lead1", true));
  await waitFor(() => expect(preview(result.current.timeline).textContent).toContain("1 queued from this board"));
  expect(result.current.hasMessages).toBe(true);
});

it("keeps a resolved receipt resolved when its message leaves the preview", async () => {
  timeline.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [user("u1", "t1", 1, "Hello lead")] }).mockResolvedValue({ rows: [] });
  send.mockResolvedValue({ delivery: "sent", ok: true });
  const { result } = renderHook(() => useLeadConversation("thr_lead1", true));
  await act(async () => { await result.current.send("Hello lead"); });
  await waitFor(() => expect(timeline).toHaveBeenCalledTimes(2));
  act(() => listeners.get("thread:changed")?.());
  await waitFor(() => expect(timeline).toHaveBeenCalledTimes(3));
  await waitFor(() => expect(preview(result.current.timeline).textContent).toContain("Sent · conversation in full thread"));
});

it("hides a resolved receipt while its user message is visible", async () => {
  timeline.mockResolvedValue({ rows: [] });
  send.mockResolvedValue({ delivery: "sent", ok: true });
  const { result } = renderHook(() => useLeadConversation("thr_lead1", true));
  await act(async () => { await result.current.send("Hello lead"); });
  timeline.mockResolvedValue({ rows: [user("u1", "t1", 1, "Hello lead")] });
  act(() => listeners.get("thread:changed")?.());
  await waitFor(() => {
    const view = preview(result.current.timeline);
    expect(view.querySelectorAll(".lb-conversation-user")).toHaveLength(1);
    expect(view.textContent).not.toContain("Sent · conversation in full thread");
  });
});

it("matches duplicate sends to distinct user rows only", async () => {
  timeline.mockResolvedValue({ rows: [] });
  send.mockResolvedValue({ delivery: "sent", ok: true });
  const { result } = renderHook(() => useLeadConversation("thr_lead1", true));
  await act(async () => { await result.current.send("Same text"); await result.current.send("Same text"); });
  timeline.mockResolvedValue({ rows: [user("u1", "t1", 1, "Same text")] });
  act(() => listeners.get("thread:changed")?.());
  await waitFor(() => expect(preview(result.current.timeline).querySelectorAll(".lb-conversation-user")).toHaveLength(2));
  expect(preview(result.current.timeline).textContent).toContain("Sent · reply pending");
  timeline.mockResolvedValue({ rows: [user("u1", "t1", 1, "Same text"), user("u2", "t2", 2, "Same text")] });
  act(() => listeners.get("thread:changed")?.());
  await waitFor(() => {
    const view = preview(result.current.timeline);
    expect(view.querySelectorAll(".lb-conversation-user")).toHaveLength(2);
    expect(view.textContent).not.toContain("Sent · reply pending");
  });
  expect(send).toHaveBeenCalledTimes(2);
});


it("keeps chat available if realtime subscription fails", async () => {
  subscriptionFails = true;
  timeline.mockResolvedValue({ rows: [] });
  send.mockResolvedValue({ delivery: "sent", ok: true });
  const { result } = renderHook(() => useLeadConversation("thr_lead1", true));
  await act(async () => { await result.current.send("Hello lead"); });
  expect(send).toHaveBeenCalledTimes(1);
  expect(preview(result.current.timeline).textContent).toContain("Sent · reply pending");
});

it("does not resolve a repeated prompt against an older nested user row", async () => {
  const old = { ...user("old", "old-turn", 10, "Repeat prompt"), sourceSeqEnd: 50 };
  const nested = { kind: "turn", turnId: "old-turn", status: "completed", sourceSeqStart: 1, sourceSeqEnd: 50, children: [old] };
  timeline.mockResolvedValue({ rows: [nested] });
  send.mockResolvedValue({ delivery: "sent", ok: true });
  const { result } = renderHook(() => useLeadConversation("thr_lead1", true));
  await waitFor(() => expect(result.current.hasMessages).toBe(true));
  await act(async () => { await result.current.send("Repeat prompt"); });
  await waitFor(() => expect(timeline.mock.calls.length).toBeGreaterThan(1));
  let view = preview(result.current.timeline);
  expect(view.querySelectorAll(".lb-conversation-user")).toHaveLength(2);
  expect(view.textContent).toContain("Sent · reply pending");
  timeline.mockResolvedValue({ rows: [nested, user("new", "new-turn", 51, "Repeat prompt")] });
  act(() => listeners.get("thread:changed")?.());
  await waitFor(() => {
    view = preview(result.current.timeline);
    expect(view.querySelectorAll(".lb-conversation-user")).toHaveLength(2);
    expect(view.textContent).not.toContain("Sent · reply pending");
  });
});

it("reconciles a queued receipt after the queue releases before a timeline row appears", async () => {
  timeline.mockResolvedValue({ rows: [] });
  queue.mockResolvedValue([{ id: "q1", originPluginId: "lead-board", initiator: "user" }]);
  send.mockResolvedValue({ delivery: "queued", ok: true, queuedMessage: { id: "q1" } });
  const { result } = renderHook(() => useLeadConversation("thr_lead1", true));
  await act(async () => { await result.current.send("Queued prompt"); });
  await waitFor(() => expect(preview(result.current.timeline).textContent).toContain("Queued for the lead"));
  queue.mockResolvedValue([]);
  act(() => listeners.get("thread:changed")?.());
  await waitFor(() => expect(preview(result.current.timeline).textContent).toContain("Delivery unconfirmed"));
  timeline.mockResolvedValue({ rows: [user("queued-user", "t2", 1, "Queued prompt")] });
  act(() => listeners.get("thread:changed")?.());
  await waitFor(() => {
    const view = preview(result.current.timeline);
    expect(view.querySelectorAll(".lb-conversation-user")).toHaveLength(1);
    expect(view.textContent).not.toContain("Delivery unconfirmed");
  });
  timeline.mockResolvedValue({ rows: [] });
  act(() => listeners.get("thread:changed")?.());
  await waitFor(() => expect(preview(result.current.timeline).textContent).toContain("Sent · conversation in full thread"));
});


it("shows exhausted queue delivery as failure while retrying remains pending", async () => {
  timeline.mockResolvedValue({ rows: [] });
  send.mockResolvedValue({ delivery: "queued", ok: true, queuedMessage: { id: "q1" } });
  queue.mockResolvedValue([{ id: "q1", state: "failed_retrying", originPluginId: "lead-board", initiator: "user" }]);
  const { result } = renderHook(() => useLeadConversation("thr_lead1", true));
  await act(async () => { await result.current.send("Queued prompt"); });
  await waitFor(() => expect(preview(result.current.timeline).textContent).toContain("Queue retrying"));
  queue.mockResolvedValue([{ id: "q1", state: "failed_exhausted", originPluginId: "lead-board", initiator: "user" }]);
  act(() => listeners.get("thread:changed")?.());
  await waitFor(() => expect(preview(result.current.timeline).textContent).toContain("Queue failed"));
  expect(preview(result.current.timeline).textContent).toContain("Open full Lead thread");
});

it("hides automated uptime recoveries while keeping questions and failure alerts", async () => {
  const notice = "uptime: sample/lab recovered (HTTP 200) https://lab.example.test";
  timeline.mockResolvedValue({ rows: [
    user("job", "t1", 1, notice),
    answer("auto", "t1", 2, "Service restored"),
    { kind: "turn", turnId: "t1", status: "completed" },
    user("human", "t2", 3, "What caused this " + notice),
    user("error", "t3", 4, "uptime: sample/lab failing (HTTP 503) https://lab.example.test"),
  ] });
  const { result } = renderHook(() => useLeadConversation("thr_lead1", true));
  await waitFor(() => expect(result.current.hasMessages).toBe(true));
  const view = preview(result.current.timeline);
  expect(view.querySelectorAll(".lb-conversation-user")).toHaveLength(2);
  expect(view.textContent).toContain("What caused this");
  expect(view.textContent).toContain("failing");
  expect(view.textContent).not.toContain("Service restored");
});
