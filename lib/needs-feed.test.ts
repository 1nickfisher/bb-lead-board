import { describe, expect, it } from "vitest";
import panelFilter from "../fixtures/panel-filter.json";
import { parseBoard, parseNeedsFeed, withNeedsFeed, type Board } from "./board";

const card = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Card ${id}`,
  project: "factory",
  tag: "",
  context: "Synthetic context",
  options: [{ label: "Go", phrase: `${id}: go`, recommended: true, why: "Synthetic" }],
  risk: "none",
  link: "",
  approvalId: null,
  createdAt: "2026-11-04T12:00:00Z",
  ...extra,
});

function board(): Board {
  const parsed = parseBoard(
    JSON.stringify({
      schema: 1,
      updatedAt: "2026-11-04T12:00:00Z",
      updatedBy: "lead",
      decisions: [
        card("mine"),
        card("held"), // on a hold: needs local state, never in board.json
        card("stale", { expiresAt: "2026-11-01T00:00:00Z" }),
        card("alert", { owner: "lead", expiresAt: "2026-12-01T00:00:00Z" }),
        card("lead-old", { needs: { ref: "abc123def456", where: "here", thread: "" } }),
      ],
      comingUp: [],
      inFlight: [],
      done: [],
    }),
  );
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.board;
}

const feed = (...ids: string[]) => {
  const parsed = parseNeedsFeed(JSON.stringify({ items: ids.map((id) => ({ id })), excluded: [] }));
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.ids;
};

describe("the panel shows what the needs feed lists", () => {
  it("keeps only decisions on Nick's list: not held, expired or lead-owned ones", () => {
    const shown = withNeedsFeed(board(), feed("board:mine", "lead:abc123def456", "approvals:ap1"));
    expect(shown.decisions.map((d) => d.id)).toEqual(["mine", "lead-old"]);
  });

  it("brings a held card back when the hold ends and the feed lists it again", () => {
    expect(withNeedsFeed(board(), feed("board:mine")).decisions.map((d) => d.id)).toEqual(["mine"]);
    expect(withNeedsFeed(board(), feed("board:mine", "board:held")).decisions.map((d) => d.id)).toEqual([
      "mine",
      "held",
    ]);
  });

  it("does not decide owner or expiry itself: the feed alone says what shows", () => {
    // An expired card the feed still lists (the feed owns the clock) stays; a lead-owned one it lists too.
    const shown = withNeedsFeed(board(), feed("board:stale", "board:alert"));
    expect(shown.decisions.map((d) => d.id)).toEqual(["stale", "alert"]);
  });

  it("shows nothing for decisions missing from the feed, and ignores other sources", () => {
    expect(withNeedsFeed(board(), feed("approvals:ap1", "linear:TYP-1")).decisions).toEqual([]);
  });

  it("reads old board.json files with none of the new fields", () => {
    expect(board().decisions[0]).not.toHaveProperty("owner");
  });

  it("refuses a needs feed it cannot read, so nothing stale is shown as current", () => {
    expect(parseNeedsFeed("not json").ok).toBe(false);
    expect(parseNeedsFeed(JSON.stringify({ items: "no" })).ok).toBe(false);
    expect(parseNeedsFeed(JSON.stringify({})).ok).toBe(false);
  });
});

describe("the panel filter agrees with the factory (fixtures/panel-filter.json, run by tests/test_panel_filter.py too)", () => {
  it.each(panelFilter.cases)("$name", ({ decisions, feed: ids, shown }) => {
    const base = board();
    const whole = { ...base, decisions: decisions.map((d) => ({ ...base.decisions[0]!, ...d, needs: "needs" in d ? d.needs : undefined })) };
    expect(withNeedsFeed(whole, feed(...ids)).decisions.map((d) => d.id)).toEqual(shown);
  });
});
