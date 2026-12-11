import { describe, expect, it } from "vitest";
import fixture from "../fixtures/loops.json";
import {
  attentionCount,
  groupLoops,
  loopsFreshness,
  parseLoops,
  reviewRows,
  windowLabel,
  type LoopsFile,
} from "./loops";

const text = JSON.stringify(fixture);

function load(): LoopsFile {
  const parsed = parseLoops(text);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

describe("parseLoops", () => {
  it("accepts the fixture", () => {
    expect(load().loops).toHaveLength(25);
  });

  it("rejects a malformed file with a one-line reason", () => {
    expect(parseLoops("{nope")).toEqual({ ok: false, error: "Can't read loops.json: it is not valid JSON." });
    const bad = JSON.parse(text);
    bad.loops[0].state = "fine";
    const parsed = parseLoops(JSON.stringify(bad));
    expect(parsed.ok).toBe(false);
    expect(!parsed.ok && parsed.error).toContain("loops.0.state");
    expect(parseLoops(JSON.stringify({ ...JSON.parse(text), schema: 2 })).ok).toBe(false);
  });
});

describe("groupLoops", () => {
  const groups = groupLoops(load());

  it("puts paused and failing first, sorted P1 to P4 then by name", () => {
    expect(groups.attention.map((l) => [l.priority, l.name, l.state])).toEqual([
      ["P1", "ROC merge train", "failing"],
      ["P2", "Expediter", "paused"],
      ["P3", "Kaizen scan (bb)", "failing"],
      ["P3", "ROC nightly test scan", "paused"],
    ]);
    expect(groups.running.map((l) => l.name)).toEqual(["CI watch", "Stall check"]);
  });

  it("never counts unknown as healthy", () => {
    expect(groups.unknown.map((l) => l.name)).toEqual(["Clyde poller", "Inbox Ops", "Capacity sample"]);
    expect(groups.healthy.every((l) => l.state === "healthy")).toBe(true);
    const names = groups.healthy.map((l) => l.name);
    expect(names).not.toContain("Clyde poller");
    expect(names).not.toContain("Inbox Ops");
  });

  it("leaves a finished one-shot off the page", () => {
    expect(groups.healthy.map((l) => l.name)).not.toContain("Deferred publish retry");
    expect(groups.healthy).toHaveLength(15);
  });

  it("counts paused plus failing for the Home stat", () => {
    expect(attentionCount(load())).toBe(4);
  });
});

describe("a finished failed one-shot", () => {
  function withFailedOneShot(): LoopsFile {
    const file = load();
    const retry = file.loops.find((l) => l.id === "automation:auto_synthretry1")!;
    const failed = { ...retry, state: "failing" as const, reason: "Publish failed", lastRun: { ...retry.lastRun!, result: "failed" as const }, review: { state: "needs-you" as const, reason: "Failed once" }, actions: ["fix" as const] };
    return { ...file, loops: file.loops.map((l) => (l === retry ? failed : l)) };
  }

  it("leaves Now whatever its state, and counts nowhere on the page", () => {
    const file = withFailedOneShot();
    const groups = groupLoops(file);
    expect(Object.values(groups).flat().map((l) => l.name)).not.toContain("Deferred publish retry");
    expect(attentionCount(file)).toBe(4);
  });

  it("shows in Review only for the week it ran", () => {
    const file = withFailedOneShot();
    expect(reviewRows(file, new Map()).needs.map((r) => r.loop.name)).toContain("Deferred publish retry");
    const later = { ...file, week: { from: "2026-11-10T17:40:00Z", to: "2026-11-17T17:40:00Z" } };
    expect(reviewRows(later, new Map()).needs.map((r) => r.loop.name)).not.toContain("Deferred publish retry");
  });
});

describe("loopsFreshness", () => {
  const generated = Date.parse("2026-11-10T17:40:00Z");

  it("is fresh up to staleAfterSeconds and stale after it", () => {
    const file = load();
    expect(loopsFreshness(file, generated + 60_000)).toMatchObject({ label: "checked 1 min ago", stale: false });
    expect(loopsFreshness(file, generated + 600_000).stale).toBe(false);
    expect(loopsFreshness(file, generated + 26 * 60_000)).toMatchObject({ stale: true, ago: "26 min ago" });
  });

  it("follows the file's own staleAfterSeconds", () => {
    const file = { ...load(), staleAfterSeconds: 7200 };
    expect(loopsFreshness(file, generated + 26 * 60_000).stale).toBe(false);
  });
});

describe("reviewRows", () => {
  it("splits needs-you from done, and keeps unreviewable loops out", () => {
    const review = reviewRows(load(), new Map());
    expect(review.needs.map((r) => r.loop.name)).toEqual([
      "Clyde poller",
      "ROC merge train",
      "Expediter",
      "Kaizen scan (bb)",
      "ROC nightly test scan",
      "Capacity sample",
    ]);
    expect([...review.keys.keys()]).not.toContain("launchd:host_synthmac:com.example.inbox-ops@2026-11-10");
    expect(review.needs[1]!.line).toBe("Failing since 9:00 · 5 PRs landed · 1,008 runs, 4 failed");
    expect(review.needs[0]!.key).toBe("timer:host_synth01:factory-clyde@2026-11-10");
  });

  it("drops cleared rows", () => {
    const review = reviewRows(load(), new Map([["timer:host_synth01:factory-clyde@2026-11-10", "needs|unknown|cloudroom1 hasn't reported for 25 min"]]));
    expect(review.needs.map((r) => r.loop.name)).not.toContain("Clyde poller");
  });

  it("keeps a one-shot only in the week it ran", () => {
    const file = load();
    expect(reviewRows(file, new Map()).done.map((r) => r.loop.name)).toContain("Deferred publish retry");
    const later = { ...file, week: { from: "2026-11-10T17:40:00Z", to: "2026-11-17T17:40:00Z" } };
    const names = [...reviewRows(later, new Map()).done, ...reviewRows(later, new Map()).needs].map((r) => r.loop.name);
    expect(names).not.toContain("Deferred publish retry");
    expect(names).toContain("Board refresh");
  });

  it("labels the window in Pacific time", () => {
    expect(windowLabel(load())).toBe("Nov 3–10");
  });
});
