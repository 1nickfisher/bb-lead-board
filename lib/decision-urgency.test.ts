import { expect, it } from "vitest";
import { decisionUrgency, needsConfirmation, parseBoard } from "./board";
import { sortDecisions } from "./views";
import fixture from "../fixtures/board-v2.json";

const now = Date.parse("2026-10-20T15:00:00Z");

function readCard(tag: string, extra = {}) {
  const parsed = parseBoard(JSON.stringify({ ...fixture, decisions: [
    { ...fixture.decisions[0], tag, expiresAt: "2026-10-20T16:00:00Z", ...extra },
  ], inFlight: [{ project: "factory", items: [{ text: "Deadlock", state: "blocked", link: "thread:thr_test1" }] }] }));
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.board.decisions[0]!;
}

it("requires an explicit signal and ignores rollovers, malformed dates and unrelated blockers", () => {
  for (const tag of ["", "Not urgent", "Urgent-ish", "Due 2026-02-30T10:00Z", "Due 2026-10-20", "Due 2026-10-21T15:01Z"]) {
    const card = readCard(tag, { risk: "security", link: "thread:thr_other" });
    expect(decisionUrgency(card, now)).toBeNull();
    expect(needsConfirmation(card)).toBe(true);
  }
  expect(decisionUrgency(readCard("Ops", { link: "thread:thr_test1" }), now)).toBe("Blocking work");
});

it("orders by real deadline, blockers, then age independently of the risk gate", () => {
  const later = readCard("Due 2026-10-21T15:00Z");
  const earlier = readCard("Ops · Due 2026-10-20T14:30:00Z");
  const blocker = readCard("Blocker");
  const sensitive = readCard("Security", { risk: "production" });
  expect(decisionUrgency(later, now - 1)).toBeNull();
  expect(decisionUrgency(later, now)).toBe("Due soon");
  expect(decisionUrgency(earlier, now)).toBe("Overdue");
  expect(sortDecisions([sensitive, blocker, later, earlier], now)).toEqual([earlier, later, blocker, sensitive]);
  expect(needsConfirmation(earlier)).toBe(false);
});
