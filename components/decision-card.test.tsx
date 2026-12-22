// @vitest-environment jsdom
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ContextType } from "react";
import fixture from "../fixtures/board-v2.json";
import { parseBoard, type Decision } from "../lib/board";
import { DecisionReplyContext } from "./decision-reply";
import { DecisionCard } from "./decision-card";

const navigate = { toThread: vi.fn(), openUrl: vi.fn(() => true), experimental_openFilePreview: vi.fn() };
vi.mock("@get-bb/plugin-sdk/app", () => ({ useBbNavigate: () => navigate, experimental_usePluginId: () => "lead-board" }));

function example(): Decision {
  const parsed = parseBoard(JSON.stringify(fixture));
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.board.decisions.find(decision => decision.id === "demo-tokens")!;
}

function card(decision: Decision, controls?: ContextType<typeof DecisionReplyContext>) {
  const onChoose = vi.fn();
  const onExplain = vi.fn(async () => {});
  const onSendText = vi.fn(async () => {});
  const element = <DecisionCard decision={decision} projectLabel="Factory" showProject now={Date.parse(fixture.checkedAt)}
    sent={null} sending={false} onChoose={onChoose} onExplain={onExplain} onSendText={onSendText} voice={false} />;
  const slot = render(controls === undefined ? element : <DecisionReplyContext.Provider value={controls}>{element}</DecisionReplyContext.Provider>);
  return { slot, onChoose, onExplain, onSendText };
}

beforeEach(() => { localStorage.clear(); navigate.toThread.mockReset(); });
afterEach(cleanup);

it("shows the authored brief and one stated reason, with complete background and links in Details", () => {
  const source = example();
  const decision = { ...source,
    context: "Keep the fallback while rotating tokens.\n\nOnly revoke the old token after the new token passes staging. See thr_demoplan1.",
    options: source.options.map(option => option.recommended ? { ...option, why: "because the fallback remains available until staging passes" } : option),
  };
  const { slot, onChoose } = card(decision);
  const article = slot.getByRole("article", { name: decision.title });
  expect(within(article).getByText("Keep the fallback while rotating tokens.")).toBeTruthy();
  expect(article.querySelector(".lb-why")?.textContent).toContain("Lead recommends Start now · the fallback remains available");
  expect(within(article).queryByText(/Recommended: Start now/)).toBeNull();
  const details = article.querySelector("details.lb-decision-details") as HTMLDetailsElement;
  expect(details.open).toBe(false);
  fireEvent.click(within(details).getByText("Details · full context"));
  expect(details.open).toBe(true);
  expect(within(details).getByText(/Only revoke the old token after/)).toBeTruthy();
  fireEvent.click(within(details).getByRole("button", { name: "thr_demoplan1" }));
  expect(navigate.toThread).toHaveBeenCalledWith("thr_demoplan1");
  const recommended = within(article).getByRole("button", { name: /Start now/ });
  expect(recommended.getAttribute("data-recommended")).toBe("true");
  fireEvent.click(recommended);
  expect(onChoose).toHaveBeenCalledWith(decision.options[1]);
  expect(decision.options[1]?.phrase).toBe("demo tokens: step 2 now");
});

it("keeps long unstructured risk context available and names the confirmation boundary", () => {
  const long = "Background ".repeat(30) + "Only proceed after counsel signs the final wording.";
  const decision = { ...example(), context: long, risk: "production" as const, tag: "urgent" };
  const { slot } = card(decision);
  const article = slot.getByRole("article", { name: decision.title });
  expect(article.className).toContain("lb-card-urgent");
  expect(within(article).getByTestId("urgency-badge").textContent).toBe("Urgent");
  expect(within(article).getByTestId("risk-badge").textContent).toBe("Production");
  expect(within(article).getByText("Review and confirm before sending to Lead.")).toBeTruthy();
  expect(within(article).getByText("Full context is in Details below.")).toBeTruthy();
  const details = article.querySelector("details.lb-decision-details") as HTMLDetailsElement;
  fireEvent.click(within(details).getByText("Details · full context"));
  expect(details.textContent).toContain("Only proceed after counsel signs the final wording.");
});

it("keeps risk confirmation separate from urgency styling", () => {
  const source = example();
  const risky = card({ ...source, risk: "production", tag: "Release" });
  const riskCard = risky.slot.getByRole("article", { name: source.title });
  expect(riskCard.className).not.toContain("lb-card-urgent");
  expect(within(riskCard).getByTestId("risk-badge").textContent).toBe("Production");
  expect(within(riskCard).getByText("Review and confirm before sending to Lead.")).toBeTruthy();
  risky.slot.unmount();
  const urgent = card({ ...source, risk: "none", tag: "urgent" });
  const urgentCard = urgent.slot.getByRole("article", { name: source.title });
  expect(urgentCard.className).toContain("lb-card-urgent");
  expect(within(urgentCard).queryByTestId("risk-badge")).toBeNull();
  expect(within(urgentCard).queryByText("Review and confirm before sending to Lead.")).toBeNull();
});

it("keeps the legacy inline Reply path without context and uses the composer context when provided", () => {
  const decision = example();
  const side = card(decision);
  fireEvent.click(side.slot.getByRole("button", { name: `Reply: ${decision.title}` }));
  expect(side.slot.getByRole("textbox", { name: `Reply: ${decision.title}` })).toBeTruthy();
  side.slot.unmount();
  const controls = { targetId: null, open: vi.fn(), close: vi.fn() };
  const page = card(decision, controls);
  fireEvent.click(page.slot.getByRole("button", { name: `Reply: ${decision.title}` }));
  expect(controls.open).toHaveBeenCalledWith(decision);
  expect(page.slot.queryByRole("textbox", { name: `Reply: ${decision.title}` })).toBeNull();
  page.slot.rerender(<DecisionReplyContext.Provider value={{ ...controls, targetId: decision.id }}>
    <DecisionCard decision={decision} projectLabel="Factory" showProject now={Date.parse(fixture.checkedAt)}
      sent={null} sending={false} onChoose={vi.fn()} onExplain={vi.fn(async () => {})} onSendText={vi.fn(async () => {})} voice={false} />
  </DecisionReplyContext.Provider>);
  fireEvent.click(page.slot.getByRole("button", { name: `Reply: ${decision.title}` }));
  expect(controls.close).toHaveBeenCalledTimes(1);
});
