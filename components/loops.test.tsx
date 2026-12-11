// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { loadPluginApp, renderSlot, type RenderSlotOptions } from "@get-bb/plugin-sdk/testing/app";
import boardFixture from "../fixtures/board-v2.json";
import loopsFixture from "../fixtures/loops.json";
import { listedNeedsFeed } from "../lib/needs-feed-fixture";
import { resetSentStores } from "./sent-store";
import { resetSoundStore } from "./sound";

const SETTINGS = { boardHostId: "host_board1", boardPath: "/test/board.json", leadThreadId: "thr_lead1" };
const GENERATED = Date.parse(loopsFixture.generatedAt);

/** A fake board host: board.json, needs.json and loops.json; `host.loops` is null to make loops.json unreadable. */
function fakeHost() {
  const board = JSON.stringify(boardFixture);
  const host: { loops: string | null } = { loops: JSON.stringify(loopsFixture) };
  const reply = (content: string) => ({
    content,
    contentEncoding: "utf8" as const,
    sha256: createHash("sha256").update(content).digest("hex"),
  });
  const read = vi.fn(async ({ path }: { path: string }) => {
    if (path.endsWith("/loops.json")) {
      if (host.loops === null) throw new Error("the board host did not answer");
      return reply(host.loops);
    }
    return reply(path.endsWith("/needs.json") ? listedNeedsFeed(board) : board);
  });
  const send = vi.fn(async (_args: unknown) => ({ ok: true as const, delivery: "sent" as const }));
  return { host, read, send, sdk: { files: { read }, threads: { send } } as unknown as RenderSlotOptions["sdk"] };
}

async function renderPage(subPath: string) {
  const app = await loadPluginApp(() => import("../app"));
  const fake = fakeHost();
  const slot = renderSlot(app.navPanels[0]!, { subPath }, { settings: SETTINGS, sdk: fake.sdk });
  return { slot, ...fake };
}

function sentTexts(send: ReturnType<typeof vi.fn>): string[] {
  return send.mock.calls.map((call) => (call[0] as { input: { text: string }[] }).input[0]!.text);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(GENERATED + 2 * 60_000);
  localStorage.clear();
  resetSentStores();
  resetSoundStore();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Loops page", () => {
  it("renders groups and rows with their test ids and accessible names", async () => {
    const { slot } = await renderPage("loops");
    const page = await slot.findByTestId("loops-page");
    expect(page.getAttribute("aria-labelledby")).toBe(slot.getByRole("heading", { name: "Loops" }).id);
    expect(slot.getByTestId("loops-freshness").textContent).toBe("checked 2 min ago");
    expect(slot.getByRole("navigation", { name: "Loops views" })).toBeTruthy();
    expect(slot.getByRole("button", { name: "Now" }).getAttribute("aria-current")).toBe("page");
    for (const id of ["attention", "running", "unknown", "healthy"]) {
      expect(slot.getByTestId(`loops-section-${id}`)).toBeTruthy();
    }
    const attention = within(slot.getByTestId("loops-section-attention"));
    expect(attention.getAllByTestId("loop-row").map((row) => row.getAttribute("aria-label"))).toEqual([
      "ROC merge train",
      "Expediter",
      "Kaizen scan (bb)",
      "ROC nightly test scan",
    ]);
    const train = attention.getAllByTestId("loop-row")[0]!;
    expect(train.getAttribute("data-loop-id")).toBe("timer:host_synth03:factory-train-roc");
    expect(within(train).getByText("Priority 1")).toBeTruthy();
    expect(within(train).getByTestId("loop-status").textContent).toBe("Failing");
    expect(within(train).getByTestId("loop-reason").textContent).toContain("rate limit");
    expect(train.querySelector(".lb-l-meta")?.textContent).toBe("cloudroom3 · Every 10 min · 11 min ago");
    // Healthy rows have no status word, and repeated names say which machine.
    const healthy = within(slot.getByTestId("loops-section-healthy"));
    expect(healthy.queryAllByTestId("loop-status")).toHaveLength(0);
    expect(slot.getByRole("button", { name: "Resume Expediter" })).toBeTruthy();
    expect(slot.getAllByTestId("loop-row").map((r) => r.getAttribute("aria-label"))).toContain("Capacity sample on cloudroom1");
  });

  it("Resume sends the phrase to the lead thread and shows it as waiting", async () => {
    const { slot, send } = await renderPage("loops");
    fireEvent.click(await slot.findByRole("button", { name: "Resume Expediter" }));
    await waitFor(() => expect(slot.getByTestId("loop-sent")).toBeTruthy());
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toMatchObject({ threadId: "thr_lead1", mode: "queue-if-active" });
    expect(sentTexts(send)).toEqual(["loops: resume timer:host_synth03:factory-expedite"]);
    expect(slot.getByTestId("loop-sent").textContent).toContain("Sent: waiting for the lead");
    expect(slot.queryByRole("button", { name: "Resume Expediter" })).toBeNull();
  });

  it("Fix sends its own phrase", async () => {
    const { slot, send } = await renderPage("loops");
    fireEvent.click(await slot.findByRole("button", { name: "Fix ROC merge train" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(sentTexts(send)).toEqual(["loops: fix timer:host_synth03:factory-train-roc"]);
  });

  it("gives unknown rows no button", async () => {
    const { slot } = await renderPage("loops");
    const unknown = within(await slot.findByTestId("loops-section-unknown"));
    expect(unknown.getAllByTestId("loop-row")).toHaveLength(3);
    expect(unknown.queryAllByRole("button")).toHaveLength(0);
    expect(unknown.getAllByTestId("loop-status").map((s) => s.textContent)).toEqual(["Unknown", "Unknown", "Unknown"]);
  });

  it("keeps the last good snapshot and shows the alert when a read fails", async () => {
    const { slot, host } = await renderPage("loops");
    await slot.findByTestId("loops-section-attention");
    host.loops = null;
    document.dispatchEvent(new Event("visibilitychange"));
    const alert = await slot.findByTestId("loops-read-error");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toBe("Can't read loops.json: the board host did not answer. Showing the last good snapshot.");
    expect(slot.getAllByTestId("loop-row").length).toBeGreaterThan(20);
  });

  it("shows the stale banner once the file is older than staleAfterSeconds", async () => {
    vi.setSystemTime(GENERATED + 26 * 60_000);
    const { slot } = await renderPage("loops");
    const banner = await slot.findByTestId("loops-stale-banner");
    expect(banner.textContent).toBe("Loops last checked 26 min ago.");
    expect(banner.getAttribute("role")).toBe("status");
  });
});

describe("snapshot changes", () => {
  const poll = () => document.dispatchEvent(new Event("visibilitychange"));

  it("offers Fix again when a failing loop gets a new run and reason", async () => {
    const { slot, host, send } = await renderPage("loops");
    fireEvent.click(await slot.findByRole("button", { name: "Fix ROC merge train" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(slot.queryByRole("button", { name: "Fix ROC merge train" })).toBeNull();
    const next = JSON.parse(host.loops!);
    const train = next.loops.find((l: { id: string }) => l.id === "timer:host_synth03:factory-train-roc");
    train.lastRun.at = "2026-11-10T17:41:00Z";
    train.reason = "Disk full on the last run";
    host.loops = JSON.stringify(next);
    poll();
    expect(await slot.findByRole("button", { name: "Fix ROC merge train" })).toBeTruthy();
    expect(slot.getByText("Disk full on the last run")).toBeTruthy();
  });

  it("asks about a new failure in a later snapshot even after Done was cleared", async () => {
    const { slot, host } = await renderPage("loops/review");
    fireEvent.click(await slot.findByRole("button", { name: /^All look good/ }));
    await waitFor(() => expect(slot.queryByTestId("review-section-done")).toBeNull());
    const next = JSON.parse(host.loops!);
    next.week.to = "2026-11-10T17:45:00Z";
    next.generatedAt = next.week.to;
    const uptime = next.loops.find((l: { id: string }) => l.id === "timer:host_synth03:factory-uptime");
    Object.assign(uptime, { state: "failing", reason: "Probe timed out", actions: ["fix"], review: { state: "needs-you", reason: "Failing since 17:45" } });
    host.loops = JSON.stringify(next);
    poll();
    expect(await slot.findByRole("button", { name: "Looks good: Uptime" })).toBeTruthy();
  });
});

describe("Loops review", () => {
  it("lists what needs you, with Looks good stored only in this browser", async () => {
    const { slot, send } = await renderPage("loops/review");
    await slot.findByTestId("loops-review");
    expect(slot.getByTestId("review-window").textContent).toBe("Nov 3–10");
    const needs = within(slot.getByTestId("review-section-needs"));
    expect(needs.getAllByTestId("review-row")).toHaveLength(6);
    fireEvent.click(needs.getByRole("button", { name: "Looks good: Clyde poller" }));
    await waitFor(() => expect(needs.getAllByTestId("review-row")).toHaveLength(5));
    expect(send).not.toHaveBeenCalled();
    const stored = Object.entries(localStorage).find(([key]) => key.endsWith(":loops-cleared"));
    expect(stored?.[1]).toContain("timer:host_synth01:factory-clyde@2026-11-10");
  });

  it("keeps Resume and Fix beside Looks good on a needs-you row", async () => {
    const { slot, send } = await renderPage("loops/review");
    const needs = within(await slot.findByTestId("review-section-needs"));
    fireEvent.click(needs.getByRole("button", { name: "Resume ROC nightly test scan" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(sentTexts(send)).toEqual(["loops: resume automation:auto_synthrocscan"]);
  });

  it("clears Done in one tap, then says All clear once everything is reviewed", async () => {
    const { slot, send } = await renderPage("loops/review");
    await slot.findByTestId("review-section-done");
    const doneCount = within(slot.getByTestId("review-section-done")).getAllByTestId("review-row").length;
    fireEvent.click(slot.getByRole("button", { name: `All look good: ${doneCount} done` }));
    await waitFor(() => expect(slot.queryByTestId("review-section-done")).toBeNull());
    for (const button of slot.getAllByTestId("review-clear")) fireEvent.click(button);
    expect((await slot.findByTestId("review-empty")).textContent).toBe("All clear");
    expect(send).not.toHaveBeenCalled();
  });
});

describe("Home stat", () => {
  it("shows the paused plus failing count and opens the page", async () => {
    const { slot } = await renderPage("");
    const overviewBtn = await slot.findByTestId("corner-overview");
    await waitFor(() => expect(overviewBtn.textContent).toContain("4 loops"));
    fireEvent.click(overviewBtn);
    const stat = await slot.findByRole("button", { name: /Loops paused or failing/ });
    await waitFor(() => expect(stat.textContent).toBe("4Loops paused or failing"));
  });
});
