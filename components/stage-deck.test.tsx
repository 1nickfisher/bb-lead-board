// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { loadPluginApp, renderSlot, type RenderSlotOptions } from "@get-bb/plugin-sdk/testing/app";
import fixtureV2 from "../fixtures/board-v2.json";
import { fakeFiles } from "../lib/needs-feed-fixture";
import { resetSentStores } from "./sent-store";
import { resetSoundStore } from "./sound";

const SETTINGS = { boardHostId: "host_board1", boardPath: "/test/board.json", leadThreadId: "thr_lead1" };
const CHECKED = Date.parse(fixtureV2.checkedAt);

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

async function renderStage(board: unknown = clone(fixtureV2), subPath = "") {
  const app = await loadPluginApp(() => import("../app"));
  let content = JSON.stringify(board);
  const read = vi.fn(async () => ({
    path: SETTINGS.boardPath,
    content,
    contentEncoding: "utf8" as const,
    sha256: createHash("sha256").update(content).digest("hex"),
    sizeBytes: content.length,
  }));
  const send = vi.fn(async (_args: unknown): Promise<unknown> => ({ ok: true as const, delivery: "sent" as const }));
  const slot = renderSlot(
    app.navPanels[0]!,
    { subPath },
    {
      settings: SETTINGS,
      sdk: { files: fakeFiles(read, () => content), threads: { send, timeline: async () => ({rows: []}) } } as unknown as RenderSlotOptions["sdk"],
    },
  );
  await within(slot.container).findByRole("heading", { name: "Lead board" });
  await waitFor(() => expect(read).toHaveBeenCalled());
  return { slot, send, update: (next: unknown) => { content = JSON.stringify(next); } };
}

/** The board's root: a click anywhere inside the board focuses it, so its key presses start there. */
function boardRoot(slot: { container: HTMLElement }): HTMLElement {
  return slot.container.querySelector<HTMLElement>(".lb-root")!;
}

function sentText(call: unknown[]): string {
  return (call[0] as { input: { text: string }[] }).input[0]!.text;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(CHECKED + 3 * 60_000);
  localStorage.clear();
  sessionStorage.clear();
  resetSentStores();
  resetSoundStore();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Open workspace stage (Step 2)", () => {
  it("keeps the main canvas open by default with one focused card and hides dashboard panels", async () => {
    const { slot } = await renderStage();
    await slot.findByRole("article", { name: "Release Demo 1.2 to production" });
    expect(slot.getAllByRole("article")).toHaveLength(1);
    expect(slot.getByTestId("deck-pager").textContent).toContain("1 of 4 waiting");
    // Dashboard panels stay tucked in the bottom corner drawers until opened.
    expect(slot.queryByRole("region", { name: "Today" })).toBeNull();
    expect(slot.queryByRole("region", { name: "Recent" })).toBeNull();
    expect(slot.queryByRole("region", { name: "Done today" })).toBeNull();
    expect(slot.getByTestId("corner-activity").textContent).toContain("Done today · 2");
    expect(slot.getByTestId("corner-overview").textContent).toContain("3 projects");
  });

  it("navigates the card deck with Next, Previous, Arrow keys, and Put aside without sending anything", async () => {
    const { slot, send } = await renderStage();
    await slot.findByRole("article", { name: "Release Demo 1.2 to production" });

    fireEvent.keyDown(boardRoot(slot), { key: "ArrowRight" });
    expect(slot.getByRole("article").dataset.decisionId).toBe("demo-tokens");
    expect(slot.getByTestId("deck-pager").textContent).toContain("2 of 4 waiting");

    fireEvent.keyDown(boardRoot(slot), { key: "ArrowLeft" });
    expect(slot.getByRole("article").dataset.decisionId).toBe("demo-release");

    // Putting aside cycles the current card to the end of the local deck without answering it.
    fireEvent.click(slot.getByRole("button", { name: "Put this decision aside" }));
    expect(slot.getByRole("article").dataset.decisionId).toBe("demo-tokens");
    fireEvent.click(slot.getByRole("button", { name: "Previous decision" }));
    expect(slot.getByRole("article").dataset.decisionId).toBe("demo-release");
    expect(slot.getByTestId("deck-pager").textContent).toContain("4 of 4 waiting");
    expect(send).not.toHaveBeenCalled();
  });

  it("supports Cmd+1..9 option shortcuts and still requires confirmation on production cards", async () => {
    const { slot, send } = await renderStage();
    await slot.findByRole("article", { name: "Release Demo 1.2 to production" });

    // Option 2 ("Release") on a production card MUST still open the confirmation dialog.
    fireEvent.keyDown(boardRoot(slot), { key: "2", metaKey: true });
    const dialog = await slot.findByRole("dialog");
    expect(within(dialog).getByText("Production decision: send your answer?")).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    // On a non-urgent card, Cmd+2 sends the exact phrase directly.
    fireEvent.keyDown(boardRoot(slot), { key: "ArrowRight" });
    fireEvent.keyDown(boardRoot(slot), { key: "ArrowRight" });
    expect(slot.getByRole("article").dataset.decisionId).toBe("demo-copy");
    fireEvent.keyDown(boardRoot(slot), { key: "1", metaKey: true });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(sentText(send.mock.calls[0]!)).toBe("consent wording: short");
  });

  it("lets only the deck the user last used answer a window shortcut, on the card that deck shows (TYP-9146)", async () => {
    const first = await renderStage();
    const second = await renderStage();
    const a = within(first.slot.container);
    const b = within(second.slot.container);
    await a.findByRole("article", { name: "Release Demo 1.2 to production" });
    await b.findByRole("article", { name: "Release Demo 1.2 to production" });

    // The user pages the first board to the tokens card, then the second board to the consent card, so the second
    // board is the one in use; each shows a different non-urgent decision.
    fireEvent.click(a.getByRole("button", { name: "Next decision" }));
    fireEvent.click(b.getByRole("button", { name: "Next decision" }));
    fireEvent.click(b.getByRole("button", { name: "Next decision" }));
    expect(a.getByRole("article").dataset.decisionId).toBe("demo-tokens");
    expect(b.getByRole("article").dataset.decisionId).toBe("demo-copy");

    fireEvent.keyDown(b.getByRole("button", { name: "Next decision" }), { key: "1", metaKey: true });
    await waitFor(() => expect(second.send).toHaveBeenCalledTimes(1));
    expect(sentText(second.send.mock.calls[0]!)).toBe("consent wording: short");
    expect(first.send).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("gives a shortcut pressed on one board's controls to that board alone (TYP-9146 final review)", async () => {
    const first = await renderStage();
    const second = await renderStage();
    const a = within(first.slot.container);
    const b = within(second.slot.container);
    await a.findByRole("article", { name: "Release Demo 1.2 to production" });
    await b.findByRole("article", { name: "Release Demo 1.2 to production" });
    fireEvent.click(b.getByRole("button", { name: "Next decision" }));
    fireEvent.click(b.getByRole("button", { name: "Next decision" }));
    expect(b.getByRole("article").dataset.decisionId).toBe("demo-copy");

    // Cmd+1 on the first board's Refresh button belongs to the first board and its production card.
    const refresh = a.getByTestId("refresh-board");
    refresh.focus();
    fireEvent.keyDown(refresh, { key: "1", metaKey: true });
    expect(await within(document.body).findByText("Production decision: send your answer?")).toBeTruthy();
    expect(second.send).not.toHaveBeenCalled();
    expect(first.send).not.toHaveBeenCalled();
    fireEvent.click(within(document.body).getByRole("button", { name: "Cancel" }));

    // Cmd+B there opens the first board's Workspace only.
    fireEvent.keyDown(refresh, { key: "b", metaKey: true });
    expect(await a.findByTestId("drawer-overview")).toBeTruthy();
    expect(document.querySelectorAll('[data-testid="drawer-overview"]')).toHaveLength(1);
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(document.querySelector('[data-testid="drawer-overview"]')).toBeNull());
  });

  it("ignores a shortcut pressed outside every board, whatever board was used last (TYP-9146 narrow check)", async () => {
    const first = await renderStage();
    const second = await renderStage();
    const a = within(first.slot.container);
    const b = within(second.slot.container);
    await a.findByRole("article", { name: "Release Demo 1.2 to production" });
    await b.findByRole("article", { name: "Release Demo 1.2 to production" });
    fireEvent.click(a.getByRole("button", { name: "Next decision" }));
    fireEvent.click(b.getByRole("button", { name: "Next decision" }));
    fireEvent.click(b.getByRole("button", { name: "Next decision" }));
    fireEvent.click(a.getByTestId("corner-activity"));
    await a.findByTestId("drawer-activity");
    fireEvent.click(a.getByTestId("drawer-activity-backdrop"));
    await waitFor(() => expect(a.queryByTestId("drawer-activity")).toBeNull());

    // Focus then moves to a control outside both boards.
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    outside.focus();
    fireEvent.keyDown(outside, { key: "1", metaKey: true });
    fireEvent.keyDown(outside, { key: "b", metaKey: true });
    fireEvent.keyDown(window, { key: "1", metaKey: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(first.send).not.toHaveBeenCalled();
    expect(second.send).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    outside.remove();
  });

  it("sends messages directly to the lead from the floating bottom composer without triggering card shortcuts", async () => {
    const { slot, send } = await renderStage();
    await slot.findByRole("article", { name: "Release Demo 1.2 to production" });

    const input = slot.getByRole("textbox", { name: "Message the lead" }) as HTMLInputElement;
    // Shortcuts while typing in the composer must not trigger deck actions.
    fireEvent.keyDown(input, { key: "1", metaKey: true });
    expect(slot.queryByRole("dialog")).toBeNull();

    fireEvent.change(input, { target: { value: "Pause ROC merges for an hour" } });
    fireEvent.submit(slot.getByTestId("lead-composer"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(sentText(send.mock.calls[0]!)).toBe("Pause ROC merges for an hour");
    await waitFor(() => expect(input.value).toBe(""));
  });

  it("toggles Workspace overview with Cmd+B and closes drawers with Escape", async () => {
    const { slot } = await renderStage();
    await slot.findByRole("article");

    fireEvent.keyDown(boardRoot(slot), { key: "b", metaKey: true });
    expect(await slot.findByTestId("drawer-overview")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(slot.queryByTestId("drawer-overview")).toBeNull());

    fireEvent.click(slot.getByTestId("corner-activity"));
    expect(await slot.findByTestId("drawer-activity")).toBeTruthy();
    fireEvent.click(slot.getByTestId("drawer-activity-backdrop"));
    await waitFor(() => expect(slot.queryByTestId("drawer-activity")).toBeNull());
  });

  it("takes focus off the decision behind an open drawer and makes that decision inert (TYP-9146)", async () => {
    const { slot } = await renderStage();
    const card = await slot.findByRole("article", { name: "Release Demo 1.2 to production" });
    const option = within(card).getAllByRole("button")[0]!;
    option.focus();
    expect(document.activeElement).toBe(option);

    fireEvent.keyDown(option, { key: "b", metaKey: true });
    const drawer = await slot.findByTestId("drawer-overview");
    await waitFor(() => expect(drawer.contains(document.activeElement)).toBe(true));
    expect(card.closest("[inert]")).not.toBeNull();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(slot.queryByTestId("drawer-overview")).toBeNull());
    expect(slot.getByRole("article").closest("[inert]")).toBeNull();
  });

  it("keeps the composer's Send out of reach while Activity is open and returns focus on close", async () => {
    const { slot } = await renderStage();
    await slot.findByRole("article");
    const input = slot.getByRole("textbox", { name: "Message the lead" });
    fireEvent.change(input, { target: { value: "pending note" } });
    const opener = slot.getByTestId("corner-activity");
    opener.focus();
    fireEvent.click(opener);
    await slot.findByTestId("drawer-activity");
    const sendButton = within(slot.getByTestId("lead-composer")).getByRole("button", { name: "Send" });
    expect(sendButton.closest("[inert]")).not.toBeNull();
    expect(input.closest("[inert]")).not.toBeNull();
    expect(slot.getByTestId("refresh-board").closest("[inert]")).not.toBeNull();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(slot.queryByTestId("drawer-activity")).toBeNull());
    expect(sendButton.closest("[inert]")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("shows a project's activity without other projects' completions (TYP-9146)", async () => {
    const { slot } = await renderStage(clone(fixtureV2), "project/site");
    await within(slot.container).findByRole("heading", { name: "Lead board" });
    await waitFor(() => expect(slot.getByTestId("corner-activity")).toBeTruthy());
    expect(slot.getByTestId("corner-activity").textContent).not.toContain("Done today");
    fireEvent.click(slot.getByTestId("corner-activity"));
    const drawer = within(await slot.findByTestId("drawer-activity"));
    expect(drawer.getByText("Website deploy worker started")).toBeTruthy();
    expect(drawer.queryByText("Demo staging accepted")).toBeNull();
    expect(drawer.queryByText("Factory board feed merged")).toBeNull();
  });

  it("keeps Refresh usable when Cmd+B is pressed after a failed board read (TYP-9146 narrow check)", async () => {
    const { slot } = await renderStage({ schema: 3, updatedAt: "2026-10-19T12:00:00.000Z" });
    expect((await slot.findByRole("alert")).textContent).toContain("schema 3");
    const refresh = slot.getByTestId("refresh-board");
    refresh.focus();
    fireEvent.keyDown(refresh, { key: "b", metaKey: true });
    fireEvent.keyDown(window, { key: "Escape" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(slot.queryByTestId("drawer-overview")).toBeNull();
    expect(refresh.closest("[inert]")).toBeNull();
  });

  it("folds the card, jumps from a status list and advances from the middle on a queued receipt", async ({ onTestFinished }) => {
    const { slot, send } = await renderStage();
    await slot.findByRole("article");
    const button = (name: string) => slot.getByRole("button", { name });
    expect(button("Urgent 1").getAttribute("aria-expanded")).toBe("false");
    expect(button("Pending 3").getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button("Collapse decision card"));
    expect(slot.queryByRole("article")).toBeNull();
    fireEvent.keyDown(boardRoot(slot), { key: "1", metaKey: true });
    expect(slot.queryByRole("dialog")).toBeNull();
    fireEvent.click(button("Urgent 1"));
    expect(slot.getByTestId("stack-urgent").textContent).toContain("Release Demo");
    fireEvent.click(button("Pending 3"));
    expect(slot.queryByTestId("stack-urgent")).toBeNull();
    fireEvent.click(within(slot.getByTestId("stack-pending")).getByText("Rotate the demo tokens"));
    expect(slot.queryByTestId("stack-pending")).toBeNull();
    expect(slot.getByRole("article").dataset.decisionId).toBe("demo-tokens");
    expect(send).not.toHaveBeenCalled();

    const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
    onTestFinished(() => { clock.mockRestore(); });
    send.mockResolvedValueOnce({ ok: true, delivery: "queued", queuedMessage: { id: "q1" } });
    fireEvent.click(button("Start now"));
    await slot.findByRole("button", { name: "In progress 1" });
    expect(slot.getByRole("article").dataset.decisionId).toBe("demo-copy");
    expect(slot.getByTestId("deck-pager").textContent).toContain("2 of 3 waiting");
    expect(button("Pending 2")).toBeTruthy();
    fireEvent.keyDown(boardRoot(slot), { key: "1", metaKey: true, repeat: true });
    // After a keyed remount the second physical tap can be a first click on a new element.
    fireEvent.click(button("Short"), { detail: 1 });
    fireEvent.click(button("Short"), { detail: 2 });
    fireEvent.click(button("In progress 1"));
    expect(slot.getByTestId("stack-progress").textContent).toContain("Queued for Lead");
    expect(slot.getByTestId("sent-phrase").textContent).toBe("demo tokens: step 2 now");
    fireEvent.keyDown(button("In progress 1"), { key: "Escape" });
    expect(slot.queryByTestId("stack-progress")).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(1500);
    fireEvent.click(button("Short"), { detail: 1 });
    await slot.findByRole("button", { name: "In progress 2" });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("keeps completed history collapsed, newest first, and separate from new asks", async () => {
    const { slot, send } = await renderStage();
    const done = await slot.findByRole("button", { name: "Completed 3" });
    expect(done.getAttribute("aria-expanded")).toBe("false");
    expect(slot.queryByTestId("stack-completed")).toBeNull();
    fireEvent.click(done);
    const history = slot.getByTestId("stack-completed");
    const rows = Array.from(history.querySelectorAll(".lb-stack-row"));
    expect(rows).toHaveLength(3);
    expect(rows[0]!.textContent).toContain("Factory board feed merged");
    expect(rows[2]!.textContent).toContain("Yesterday's cleanup");
    fireEvent.keyDown(done, { key: "1", ctrlKey: true });
    expect(slot.queryByRole("dialog")).toBeNull();
    fireEvent.click(done);
    expect(slot.queryByTestId("stack-completed")).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("searches across all completed entries while rendering a compact first batch", async () => {
    const done = Array.from({ length: 2101 }, (_, i) => ({
      text: "Outcome " + i, decision: "record-" + i, project: i === 2100 ? "demo" : null,
    }));
    const { slot, send } = await renderStage({ ...fixtureV2, done });
    const toggle = await slot.findByRole("button", { name: "Completed 2101" });
    fireEvent.click(toggle);
    const history = slot.getByTestId("stack-completed");
    expect(history.querySelectorAll(".lb-stack-row")).toHaveLength(12);
    fireEvent.click(within(history).getByRole("button", { name: "Show 12 more" }));
    expect(history.querySelectorAll(".lb-stack-row")).toHaveLength(24);
    const search = within(history).getByRole("searchbox", { name: "Search completed" });
    for (const value of ["record-2100", "OUTCOME 2100", "Demo clinic"]) {
      fireEvent.change(search, { target: { value } });
      expect(history.querySelectorAll(".lb-stack-row")).toHaveLength(1);
      expect(history.textContent).toContain("Outcome 2100");
    }
    fireEvent.change(search, { target: { value: "no matches here" } });
    expect(history.textContent).toContain("No matching outcomes.");
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(slot.getByTestId("stack-completed").querySelectorAll(".lb-stack-row")).toHaveLength(12);
    expect(send).not.toHaveBeenCalled();
  });

  it("scopes history by project and leaves an earlier outcome separate from a re-ask", async () => {
    const { slot } = await renderStage({ ...fixtureV2, done: [
      { ...fixtureV2.done[0], project: "Demo clinic", decision: "demo-release" },
      { ...fixtureV2.done[1], project: "factory" }, fixtureV2.done[2],
    ] }, "project/demo");
    fireEvent.click(await slot.findByRole("button", { name: "Completed 1" }));
    const history = slot.getByTestId("stack-completed");
    expect(history.textContent).toContain("Demo staging accepted");
    expect(history.textContent).not.toContain("Factory board feed merged");
    expect(history.textContent).not.toContain("Yesterday's cleanup");
    expect(slot.getByRole("article").dataset.decisionId).toBe("demo-release");
  });

  it("pins a reply to its original question through navigation and push, preserving the general draft", async () => {
    const { slot, send } = await renderStage();
    const title = "Release Demo 1.2 to production";
    await slot.findByRole("article", { name: title });
    const general = () => slot.getByRole("textbox", { name: "Message the lead" }) as HTMLTextAreaElement;
    const reply = () => slot.getByRole("textbox", { name: "Reply to " + title }) as HTMLTextAreaElement;
    fireEvent.change(general(), { target: { value: "Save my other idea" } });
    fireEvent.click(slot.getByRole("button", { name: "Reply: " + title }));
    expect(reply().value).toBe("");
    fireEvent.change(reply(), { target: { value: "Can we reverse it?" } });
    fireEvent.click(slot.getByRole("button", { name: "Return to general chat" }));
    expect(general().value).toBe("Save my other idea");
    fireEvent.click(slot.getByRole("button", { name: "Reply: " + title }));
    expect(reply().value).toBe("Can we reverse it?");
    fireEvent.click(slot.getByRole("button", { name: "Next decision" }));
    expect(slot.getByRole("article").dataset.decisionId).toBe("demo-tokens");
    expect(slot.getByRole("group", { name: "Reply target" }).textContent).toContain(title);
    expect(reply().value).toBe("Can we reverse it?");
    fireEvent.click(slot.getByRole("button", { name: "Push now" }));
    await waitFor(() => expect(general().value).toBe("Save my other idea"));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toMatchObject({ mode: "steer-if-active" });
    expect(sentText(send.mock.calls[0]!)).toBe("Re: " + title + " [demo-release]\nCan we reverse it?");
    expect(slot.getByTestId("deck-pager").textContent).toContain("of 4 waiting");
  });

  it("keeps a follow-up targeted through an accepted answer and a failed reply", async () => {
    const { slot, send } = await renderStage();
    const title = "Rotate the demo tokens";
    await slot.findByRole("article");
    fireEvent.click(slot.getByRole("button", { name: "Next decision" }));
    fireEvent.click(slot.getByRole("button", { name: "Reply: " + title }));
    const box = () => slot.getByRole("textbox", { name: "Reply to " + title }) as HTMLTextAreaElement;
    fireEvent.change(box(), { target: { value: "Please save the report." } });
    fireEvent.click(slot.getByRole("button", { name: "Start now" }));
    await slot.findByRole("button", { name: "In progress 1" });
    expect(slot.getByRole("article").dataset.decisionId).toBe("demo-copy");
    expect(box().value).toBe("Please save the report.");
    send.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(slot.getByRole("button", { name: "Send reply" }));
    await waitFor(() => expect(box().readOnly).toBe(false));
    expect(sentText(send.mock.calls[1]!)).toBe("Re: " + title + " [demo-tokens]\nPlease save the report.");
    expect(box().value).toBe("Please save the report.");
    expect(slot.getByTestId("corner-overview").textContent).toContain("3 waiting");
    expect(slot.getByTestId("corner-overview").textContent).toContain("3 open assignments");
    expect(slot.getByTestId("corner-overview").textContent).not.toContain("running");
    fireEvent.click(slot.getByTestId("corner-overview"));
    const overview = within(await slot.findByTestId("drawer-overview"));
    expect(overview.getByText("Waiting on you").previousSibling?.textContent).toBe("3");
  });

  it("does not send an old reply to a revised question with the same ID and title", async () => {
    const b = clone(fixtureV2);
    const { slot, update, send } = await renderStage(b);
    const title = b.decisions[1]!.title;
    await slot.findByRole("article", { name: title });
    const toggle = () => slot.getByRole("button", { name: "Reply: " + title });
    const box = () => slot.getByRole("textbox", { name: "Reply to " + title }) as HTMLTextAreaElement;
    fireEvent.click(toggle());
    fireEvent.change(box(), { target: { value: "Yes, for the old plan" } });
    b.decisions[1]!.context = "A different proposal for the same question.";
    update(b);
    fireEvent.click(slot.getByTestId("refresh-board"));
    await slot.findByText(/Question changed or closed/);
    expect(box().value).toBe("Yes, for the old plan");
    expect((slot.getByRole("button", { name: "Send reply" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(box(), { key: "Enter", metaKey: true });
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(toggle());
    expect(box().value).toBe("");
  });

  it("keeps a non-urgent production card behind confirmation and a blocker immediately answerable", async () => {
    const b = clone(fixtureV2);
    b.decisions[1]!.tag = "Release";
    b.decisions[0]!.tag = "Intake · Blocker";
    const { slot } = await renderStage(b);
    const blocker = await slot.findByRole("article");
    expect(blocker.dataset.decisionId).toBe("demo-tokens");
    expect(within(blocker).getByTestId("urgency-badge").textContent).toBe("Blocking work");
    expect(within(blocker).queryByTestId("risk-badge")).toBeNull();
    fireEvent.click(slot.getByRole("button", { name: "Pending 3" }));
    fireEvent.click(within(slot.getByTestId("stack-pending")).getByText("Release Demo 1.2 to production"));
    expect(slot.queryByTestId("urgency-badge")).toBeNull();
    expect(slot.getByTestId("risk-badge").textContent).toBe("Production");
    fireEvent.click(slot.getByRole("button", { name: "Release" }));
    expect(await slot.findByRole("dialog")).toBeTruthy();
  });

  it("renders a calm empty stage when no decisions are waiting", async () => {
    const empty = clone(fixtureV2);
    empty.decisions = [];
    const { slot } = await renderStage(empty);
    const emptyState = await slot.findByTestId("stage-empty");
    expect(emptyState.textContent).toContain("All clear");
    expect(emptyState.textContent).toContain("Nothing needs you right now.");
    expect(slot.queryByRole("article")).toBeNull();
  });
});
