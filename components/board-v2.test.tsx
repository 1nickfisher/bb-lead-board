// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { loadPluginApp, renderSlot, type RenderSlotOptions } from "@get-bb/plugin-sdk/testing/app";
import fixtureV2 from "../fixtures/board-v2.json";
import { installFakeAudio, type FakeAudio } from "./fake-audio";
import { resetSentStores } from "./sent-store";
import { MUTE_KEY, resetSoundStore } from "./sound";
import { HIGHLIGHT_MS } from "./use-new-decisions";
import { fakeFiles } from "../lib/needs-feed-fixture";

const SETTINGS = { boardHostId: "host_board1", boardPath: "/test/board.json", leadThreadId: "thr_lead1" };
const CHECKED = Date.parse(fixtureV2.checkedAt);

type BoardJson = Record<string, unknown> & { decisions: Record<string, unknown>[] };

function fixture(): BoardJson {
  return JSON.parse(JSON.stringify(fixtureV2)) as BoardJson;
}

/** A fake board host: `host.content` is what the next files.read returns. */
function fakeSdk(board: unknown) {
  const host = { content: JSON.stringify(board) };
  const read = vi.fn(async (_args: { path: string }) => ({
    path: SETTINGS.boardPath,
    content: host.content,
    contentEncoding: "utf8" as const,
    sha256: createHash("sha256").update(host.content).digest("hex"),
    sizeBytes: host.content.length,
  }));
  const send = vi.fn(async (_args: unknown) => ({ ok: true as const, delivery: "sent" as const }));
  return { host, read, send, sdk: { files: fakeFiles(read, () => host.content), threads: { send, timeline: async () => ({rows: []}) } } as unknown as RenderSlotOptions["sdk"] };
}

type Slot = Awaited<ReturnType<typeof renderPanel>>["slot"];

/** Open the overview drawer, then the collapsed project list inside it. */
function openOverview(slot: Slot) {
  if (!slot.queryByTestId("drawer-overview")) fireEvent.click(slot.getByTestId("corner-overview"));
  return within(slot.getByTestId("drawer-overview"));
}

function openActivity(slot: Slot) {
  if (!slot.queryByTestId("drawer-activity")) fireEvent.click(slot.getByTestId("corner-activity"));
  return within(slot.getByTestId("drawer-activity"));
}

function openProjects(slot: Slot) {
  const drawer = openOverview(slot);
  const toggle = drawer.getByRole("button", { name: /^Projects/ });
  if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
  return within(drawer.getByRole("navigation", { name: "Projects" }));
}

function stepToCard(slot: Slot, title: string): HTMLElement {
  for (let i = 0; i < 12; i++) {
    const found = slot.queryByRole("article", { name: title });
    if (found) return found;
    const next = slot.queryByRole("button", { name: "Next decision" });
    if (!next) break;
    fireEvent.click(next);
  }
  return slot.getByRole("article", { name: title });
}

function collectDeckIds(slot: Slot): string[] {
  const ids: string[] = [];
  const first = slot.getByRole("article").dataset.decisionId!;
  ids.push(first);
  const next = slot.queryByRole("button", { name: "Next decision" });
  if (!next) return ids;
  for (let i = 0; i < 12; i++) {
    fireEvent.click(next);
    const id = slot.getByRole("article").dataset.decisionId!;
    if (id === first) break;
    ids.push(id);
  }
  return ids;
}

async function renderPanel(board: unknown = fixture(), rpc?: RenderSlotOptions["rpc"]) {
  const app = await loadPluginApp(() => import("../app"));
  const fake = fakeSdk(board);
  const slot = renderSlot(
    app.threadPanelActions[0]!,
    { threadId: "thr_lead1", params: null },
    { settings: SETTINGS, sdk: fake.sdk, openFilePreview: () => true, openUrl: () => true, rpc },
  );
  await slot.findByRole("heading", { name: "Lead board" });
  await slot.findByRole("article");
  return { slot, ...fake };
}

async function renderPage(subPath: string, board: unknown = fixture()) {
  const app = await loadPluginApp(() => import("../app"));
  const fake = fakeSdk(board);
  const slot = renderSlot(app.navPanels[0]!, { subPath }, { settings: SETTINGS, sdk: fake.sdk });
  await slot.findByRole("heading", { name: "Lead board" });
  await waitFor(() => expect(fake.read).toHaveBeenCalled());
  return { slot, ...fake };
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

describe("home page (schema 2)", () => {
  it("shows when the feed checked and when the board changed", async () => {
    const { slot } = await renderPanel();
    expect(slot.getByTestId("freshness").textContent).toBe("checked 3 min ago · last change 13 min ago");
    expect(slot.queryByTestId("stale-banner")).toBeNull();
  });

  it("shows the stale banner only once checkedAt is over 10 minutes old", async () => {
    vi.setSystemTime(CHECKED + 11 * 60_000);
    const { slot } = await renderPanel();
    expect(slot.getByTestId("stale-banner").textContent).toContain("The feed last checked the board 11 min ago");
  });

  it("is not stale when the board has not changed for hours but was just checked", async () => {
    const board = fixture();
    board.updatedAt = "2026-10-20T08:00:00.000Z";
    const { slot } = await renderPanel(board);
    expect(slot.getByTestId("freshness").textContent).toBe("checked 3 min ago · last change 9 h ago");
    expect(slot.queryByTestId("stale-banner")).toBeNull();
  });

  it("shows today's stats inside the overview drawer", async () => {
    const { slot } = await renderPanel();
    const drawer = openOverview(slot);
    const stats = within(drawer.getByRole("region", { name: "Today" }));
    expect(stats.getByText("Merged today").previousSibling?.textContent).toBe("4");
    expect(stats.getByText("Released today").previousSibling?.textContent).toBe("1");
    expect(stats.getByText("Reviews").previousSibling?.textContent).toBe("6");
    expect(stats.getByText("Open assignments").previousSibling?.textContent).toBe("3");
    expect(stats.getByText("Waiting on you").previousSibling?.textContent).toBe("4");
  });

  it("orders decisions production or security first, then oldest across the deck", async () => {
    const { slot } = await renderPanel();
    expect(collectDeckIds(slot)).toEqual([
      "demo-release",
      "demo-tokens",
      "demo-copy",
      "machine-hygiene-cloudroom2",
    ]);
  });

  it("shows each card's age and flags one waiting over a day", async () => {
    const { slot } = await renderPanel();
    const recent = within(stepToCard(slot, "Release Demo 1.2 to production"));
    expect(recent.getByTestId("asked-age").textContent).toBe("asked 1 h ago");
    const old = within(stepToCard(slot, "Rotate the demo tokens"));
    expect(old.getByTestId("asked-age").textContent).toBe("asked 1 d agoover a day");
    expect(old.getByTestId("asked-age").className).toContain("lb-age-old");
  });

  it("names a card's risk in a badge with an icon, not by colour alone", async () => {
    const { slot } = await renderPanel();
    const release = within(stepToCard(slot, "Release Demo 1.2 to production"));
    expect(release.getByTestId("risk-badge").textContent).toBe("Production");
    expect(release.getByTestId("risk-badge").querySelector("svg")).not.toBeNull();
    expect(within(stepToCard(slot, "Pick the consent form wording")).queryByTestId("risk-badge")).toBeNull();
  });

  it("sends explain <decision id> without answering the decision", async () => {
    const { slot, send } = await renderPanel();
    const card = within(stepToCard(slot, "Release Demo 1.2 to production"));
    fireEvent.click(card.getByRole("button", { name: "Explain: Release Demo 1.2 to production" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(sentText(send.mock.calls[0]!)).toBe("explain demo-release");
    expect(slot.queryByRole("dialog")).toBeNull();
    expect(card.getByRole("button", { name: /Release$/ })).toBeTruthy();
    expect(card.queryByText(/Sent: waiting for the lead/)).toBeNull();
  });

  it("opens thread and file links with bb navigation and keeps https links", async () => {
    const { slot } = await renderPanel();
    const tokens = within(stepToCard(slot, "Rotate the demo tokens"));
    fireEvent.click(tokens.getByText(/Details · links/));
    const links = within(tokens.getByRole("list", { name: "Links" }));
    fireEvent.click(links.getByRole("button", { name: "Lead thread note" }));
    fireEvent.click(links.getByRole("button", { name: "Plan" }));
    expect(links.getByRole("link", { name: "PR 42" }).getAttribute("href")).toBe("https://example.com/demo/pull/42");
    expect(slot.navigateCalls).toContainEqual({ method: "toThread", threadId: "thr_demoplan1" });
    expect(slot.navigateCalls).toContainEqual({
      method: "experimental_openFilePreview",
      options: { target: { kind: "thread-storage", threadId: "thr_lead1", path: "plans/demo-tokens.md" }, location: null },
    });
  });

  it("links thread ids mentioned in a card's context", async () => {
    const { slot } = await renderPanel();
    stepToCard(slot, "Rotate the demo tokens");
    fireEvent.click(slot.getByRole("button", { name: "thr_demoplan1" }));
    expect(slot.navigateCalls).toContainEqual({ method: "toThread", threadId: "thr_demoplan1" });
  });

  it("summarises a machine-hygiene card in one line with details collapsed", async () => {
    const { slot } = await renderPanel();
    const card = stepToCard(slot, "Machine hygiene: cloudroom2");
    expect(within(card).getByText("cloudroom2: 6 unused images, 705 MB")).toBeTruthy();
    const details = card.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain("sha256:aaa111");
  });

  it("shows the launch gauge with counts, blocked gates first, and opens a gate's link", async () => {
    const { slot } = await renderPanel();
    const drawer = openOverview(slot);
    const region = drawer.getByRole("region", { name: "Launch: Demo clinic launch" });
    fireEvent.click(region.querySelector("summary.lb-launch-row")!);
    const launch = within(region.querySelector(".lb-launch-body") as HTMLElement);
    expect(launch.getByRole("img", { name: "4 done, 2 in progress, 1 blocked, 1 not started of 8 gates" })).toBeTruthy();
    const legend = within(launch.getByRole("list", { name: "Gate status" }));
    expect(legend.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Done 4",
      "In progress 2",
      "Blocked 1",
      "Not started 1",
    ]);
    const blocked = within(launch.getByRole("list", { name: "Blocked gates" }));
    fireEvent.click(blocked.getByRole("button", { name: /Signed safety plan/ }));
    expect(slot.navigateCalls).toContainEqual({ method: "toThread", threadId: "thr_gate3" });
  });

  it("sorts and filters recent activity inside the activity drawer", async () => {
    const { slot } = await renderPanel();
    const drawer = openActivity(slot);
    const recent = drawer.getByRole("region", { name: "Recent" });
    const texts = () => Array.from(recent.querySelectorAll(".lb-ev-text")).map((node) => node.textContent);
    expect(texts()[0]).toBe("Consent form layout merged to staging");
    fireEvent.change(within(recent).getByRole("combobox", { name: "Sort recent activity" }), {
      target: { value: "oldest-waiting" },
    });
    expect(texts()[0]).toBe("Payments review is waiting on a test account");
    fireEvent.change(within(recent).getByRole("combobox", { name: "Filter recent activity by project" }), {
      target: { value: "site" },
    });
    expect(texts()).toEqual(["Website deploy worker started"]);
  });

  it("shows the done-today strip with only today's items", async () => {
    const { slot } = await renderPanel();
    const drawer = openActivity(slot);
    const strip = drawer.getByRole("region", { name: "Done today" });
    expect(within(strip).getByText("Done today · 2")).toBeTruthy();
    expect(strip.textContent).not.toContain("Yesterday's cleanup");
  });
});

describe("project view", () => {
  it("opens from a project chip in the overview drawer and returns home", async () => {
    const { slot } = await renderPanel();
    fireEvent.click(openProjects(slot).getByRole("button", { name: /Demo clinic/ }));
    await slot.findByRole("button", { name: /All projects · Demo clinic/ });
    expect(collectDeckIds(slot)).toEqual(["demo-release", "demo-copy"]);
    const overview = openOverview(slot);
    expect(overview.getByRole("region", { name: "In flight" }).textContent).toContain("Payments review");
    expect(overview.getByRole("region", { name: "Coming up" }).textContent).toContain("Payments retry policy");
    expect(overview.getByRole("region", { name: "Launch: Demo clinic launch" })).toBeTruthy();
    fireEvent.click(overview.getByRole("button", { name: "All projects" }));
    await waitFor(() => expect(slot.queryByRole("button", { name: /All projects · Demo clinic/ })).toBeNull());
  });

  it("filters project decisions when opening a project from overview", async () => {
    const { slot } = await renderPanel();
    fireEvent.click(openProjects(slot).getByRole("button", { name: /Factory/ }));
    await slot.findByRole("button", { name: /All projects · Factory/ });
    expect(collectDeckIds(slot)).toEqual(["demo-tokens", "machine-hygiene-cloudroom2"]);
  });

  it("renders a project from the sidebar page's sub-path", async () => {
    const { slot } = await renderPage("project/site");
    await slot.findByRole("button", { name: /All projects · Demo website/ });
    expect(slot.getByText("Nothing needs you right now.")).toBeTruthy();
  });

  it("navigates the sidebar page to a project's sub-path", async () => {
    const { slot } = await renderPage("");
    await slot.findByTestId("corner-overview");
    fireEvent.click(openProjects(slot as unknown as Slot).getByRole("button", { name: /Factory/ }));
    expect(slot.navigateCalls).toContainEqual({
      method: "toPluginPanel",
      path: "board",
      options: { subPath: "project/factory" },
    });
  });
});

describe("projects accordion (TYP-1869)", () => {
  it("starts collapsed with a one-line summary inside overview and opens on click", async () => {
    const { slot } = await renderPanel();
    const drawer = openOverview(slot);
    const toggle = drawer.getByRole("button", { name: /^Projects/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(drawer.getByTestId("projects-summary").textContent).toBe("3 projects · 2 need you · 1 blocked");
    expect(drawer.queryByRole("navigation", { name: "Projects" })).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(drawer.getByRole("navigation", { name: "Projects" })).toBeTruthy();
    fireEvent.click(toggle);
    expect(drawer.queryByRole("navigation", { name: "Projects" })).toBeNull();
  });

  it("remembers open or closed for the window", async () => {
    const first = await renderPanel();
    openProjects(first.slot);
    cleanup();
    const second = await renderPanel();
    const drawer2 = openOverview(second.slot);
    expect(drawer2.getByRole("button", { name: /^Projects/ }).getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(drawer2.getByRole("button", { name: /^Projects/ }));
    cleanup();
    const third = await renderPanel();
    const drawer3 = openOverview(third.slot);
    expect(drawer3.getByRole("button", { name: /^Projects/ }).getAttribute("aria-expanded")).toBe("false");
  });

  it("orders chips by status and labels each status with an icon and words", async () => {
    const { slot } = await renderPanel();
    const chips = openProjects(slot).getAllByRole("button");
    expect(chips.map((chip) => [chip.dataset.projectId, chip.dataset.status])).toEqual([
      ["demo", "urgent"],
      ["factory", "needs-you"],
      ["site", "active"],
    ]);
    expect(chips.map((chip) => chip.querySelector(".lb-chip-status")?.textContent)).toEqual([
      "Urgent",
      "Needs you",
      "Active",
    ]);
    expect(chips[0]!.getAttribute("aria-label")).toBe("Demo clinic, needs you, urgent, 2 waiting on you, blocked work");
    for (const chip of chips) expect(chip.querySelector("svg.lb-chip-icon")).not.toBeNull();
    expect(chips[0]!.textContent).toContain("blocked");
  });
});

describe("new-decision sound (TYP-1869)", () => {
  let audio: FakeAudio;

  beforeEach(() => {
    audio = installFakeAudio();
  });

  afterEach(() => {
    audio.uninstall();
  });

  function withDecision(board: BoardJson, id: string): BoardJson {
    const copy = JSON.parse(JSON.stringify(board)) as BoardJson;
    copy.decisions.push({ ...copy.decisions[2]!, id, title: `Decision ${id}` });
    return copy;
  }

  async function poll(slot: Slot, read: ReturnType<typeof fakeSdk>["read"]) {
    const calls = read.mock.calls.length;
    fireEvent.click(slot.getByRole("button", { name: "Refresh the board" }));
    await waitFor(() => expect(read.mock.calls.length).toBe(calls + 1));
    await act(async () => {});
  }

  async function arm() {
    await act(async () => {
      window.dispatchEvent(new Event("pointerdown"));
    });
  }

  it("hints until a user gesture arms the sound, then hides the hint", async () => {
    const { slot } = await renderPanel();
    expect(slot.getByTestId("sound-hint").textContent).toContain("turn on the sound");
    await arm();
    expect(slot.queryByTestId("sound-hint")).toBeNull();
  });

  it("never chimes or highlights on the first load", async () => {
    const { slot } = await renderPanel();
    await arm();
    expect(audio.chimes()).toBe(0);
    expect(slot.queryByTestId("new-badge")).toBeNull();
  });

  it("chimes once and highlights each new card when a poll brings new decisions", async () => {
    const { slot, host, read } = await renderPanel();
    await arm();
    host.content = JSON.stringify(withDecision(withDecision(fixture(), "new-1"), "new-2"));
    await poll(slot, read);
    expect(audio.chimes()).toBe(1);
    const card1 = stepToCard(slot, "Decision new-1");
    expect(card1.classList.contains("lb-card-new")).toBe(true);
    expect(within(card1).getByTestId("new-badge")).toBeTruthy();
    const card2 = stepToCard(slot, "Decision new-2");
    expect(card2.classList.contains("lb-card-new")).toBe(true);
    expect(within(card2).getByTestId("new-badge")).toBeTruthy();
  });

  it("drops the new badge and highlight once the highlight duration passes", async () => {
    const { slot, host, read } = await renderPanel();
    await arm();
    host.content = JSON.stringify(withDecision(fixture(), "new-1"));
    // Fake the timers only for the poll that brings the card, so the expiry
    // timer the hook starts runs on the fake clock.
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      fireEvent.click(slot.getByRole("button", { name: "Refresh the board" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const card = stepToCard(slot, "Decision new-1");
      expect(within(card).getByTestId("new-badge")).toBeTruthy();
      expect(audio.chimes()).toBe(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(HIGHLIGHT_MS - 1);
      });
      expect(within(card).getByTestId("new-badge")).toBeTruthy();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(slot.queryByTestId("new-badge")).toBeNull();
      expect(card.classList.contains("lb-card-new")).toBe(false);
      expect(audio.chimes()).toBe(1);
    } finally {
      vi.useFakeTimers({ toFake: ["Date"] });
    }
    expect(read).toHaveBeenCalled();
  });

  it("stays silent when a poll repeats the same decisions", async () => {
    const { slot, host, read } = await renderPanel();
    await arm();
    host.content = JSON.stringify({ ...fixture(), checkedAt: "2026-10-20T17:00:00.000Z" });
    await poll(slot, read);
    expect(audio.chimes()).toBe(0);
  });

  it("mutes from the header, persisted, and stays silent while muted", async () => {
    const { slot, host, read } = await renderPanel();
    await arm();
    const mute = slot.getByRole("button", { name: "Mute the new-decision sound" });
    expect(mute.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(mute);
    const unmute = slot.getByRole("button", { name: "Unmute the new-decision sound" });
    expect(unmute.getAttribute("aria-pressed")).toBe("true");
    expect(localStorage.getItem(MUTE_KEY)).toBe("1");
    host.content = JSON.stringify(withDecision(fixture(), "new-1"));
    await poll(slot, read);
    const card = stepToCard(slot, "Decision new-1");
    expect(audio.chimes()).toBe(0);
    expect(within(card).getByTestId("new-badge")).toBeTruthy();
  });

  it("starts muted when the window saved mute", async () => {
    localStorage.setItem(MUTE_KEY, "1");
    resetSoundStore();
    const { slot } = await renderPanel();
    expect(slot.getByRole("button", { name: "Unmute the new-decision sound" })).toBeTruthy();
    expect(slot.queryByTestId("sound-hint")).toBeNull();
  });
});

describe("force refresh (TYP-1869)", () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  type RefreshAnswer = { ok: true } | { ok: false; reason: string; retryInMs: number | null };

  it("re-reads at once, rebuilds the feed with a spinner, then reads again", async () => {
    const gate = deferred<RefreshAnswer>();
    const refreshBoard = vi.fn((_input: unknown) => gate.promise);
    const { slot, read } = await renderPanel(fixture(), { refreshBoard } as never);
    const before = read.mock.calls.length;
    const button = slot.getByTestId("refresh-board");
    expect(button.getAttribute("aria-label")).toBe("Refresh the board");
    expect(button.parentElement?.getAttribute("title")).toBe("Refresh the board");
    fireEvent.click(button);
    expect(read.mock.calls.length).toBe(before + 1);
    await waitFor(() => expect(refreshBoard).toHaveBeenCalledWith({}));
    await waitFor(() => expect(button.getAttribute("aria-busy")).toBe("true"));
    expect(button.getAttribute("aria-label")).toBe("Rebuilding the board…");
    expect(button.querySelector(".lb-spin")).not.toBeNull();

    // A second tap while it runs re-reads but starts no second rebuild.
    fireEvent.click(button);
    expect(read.mock.calls.length).toBe(before + 2);
    expect(refreshBoard).toHaveBeenCalledTimes(1);

    await act(async () => gate.resolve({ ok: true }));
    await waitFor(() => expect(read.mock.calls.length).toBe(before + 3));
    expect(button.getAttribute("aria-busy")).toBe("false");
    expect(slot.queryByTestId("refresh-error")).toBeNull();
  });

  it("shows a failure and keeps the last good board", async () => {
    const refreshBoard = vi.fn(async () => ({
      ok: false,
      reason: "The feed was rebuilt moments ago. Try again in 9 s.",
      retryInMs: 9_000,
    }));
    const { slot } = await renderPanel(fixture(), { refreshBoard } as never);
    fireEvent.click(slot.getByTestId("refresh-board"));
    const banner = await slot.findByTestId("refresh-error");
    expect(banner.textContent).toContain("Could not rebuild the board: The feed was rebuilt moments ago. Try again in 9 s.");
    expect(banner.textContent).toContain("Showing the last board read.");
    expect(slot.getByRole("article")).toBeTruthy();
  });

  it("shows an rpc error the same way", async () => {
    const refreshBoard = vi.fn(async () => Promise.reject(new Error("server unavailable")));
    const { slot } = await renderPanel(fixture(), { refreshBoard } as never);
    fireEvent.click(slot.getByTestId("refresh-board"));
    expect((await slot.findByTestId("refresh-error")).textContent).toContain("server unavailable");
    expect(slot.getByRole("article")).toBeTruthy();
  });
});

describe("launch disclosure", () => {
  const KEY = "lead-board:launch-open:demo-launch";
  const region = (slot: Slot) => openOverview(slot).getByRole("region", { name: "Launch: Demo clinic launch" });
  const details = (slot: Slot) => region(slot).querySelector("details.lb-launch-disclose") as HTMLDetailsElement;
  const row = (slot: Slot) => region(slot).querySelector("summary.lb-launch-row") as HTMLElement;

  it("is collapsed by default to one row with the done count and bar", async () => {
    const { slot } = await renderPanel();
    expect(details(slot).open).toBe(false);
    expect(row(slot).querySelector(".lb-launch-count")!.textContent).toBe("4 of 8 done");
    expect(within(row(slot)).getByRole("img", { name: "4 done, 2 in progress, 1 blocked, 1 not started of 8 gates" })).toBeTruthy();
  });

  it("expands and collapses from the row", async () => {
    const { slot } = await renderPanel();
    fireEvent.click(row(slot));
    await waitFor(() => expect(details(slot).open).toBe(true));
    expect(localStorage.getItem(KEY)).toBe("1");
    fireEvent.click(row(slot));
    await waitFor(() => expect(details(slot).open).toBe(false));
    expect(localStorage.getItem(KEY)).toBe("0");
  });

  it("keeps the open state across a remount", async () => {
    const first = await renderPanel();
    fireEvent.click(row(first.slot));
    await waitFor(() => expect(details(first.slot).open).toBe(true));
    cleanup();
    const again = await renderPanel();
    expect(details(again.slot).open).toBe(true);
  });

  it("falls back to closed for a bad stored value", async () => {
    localStorage.setItem(KEY, "yes please");
    const { slot } = await renderPanel();
    expect(details(slot).open).toBe(false);
  });
});
