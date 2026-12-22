import { expect, it } from "vitest";
import { decisionContext, decisionReason } from "./decision-presentation";

it("uses an authored first paragraph as the brief and preserves the complete background", () => {
  expect(decisionContext("Approve the staging copy.\n\nOnly after the legal review; source: thr_review1.")).toEqual({
    brief: "Approve the staging copy.", background: "Only after the legal review; source: thr_review1.",
  });
});

it("shows a short unstructured legacy context whole but moves long conditions into Details", () => {
  expect(decisionContext("Check the legal review before approving.")).toEqual({ brief: "Check the legal review before approving.", background: null });
  const long = "Background ".repeat(30) + "Only proceed after the legal review.";
  expect(decisionContext(long)).toEqual({ brief: null, background: long });
  expect(decisionContext(null)).toEqual({ brief: null, background: null });
});

it("removes only a redundant leading because from the lead's stated reason", () => {
  expect(decisionReason(" because it preserves the fallback, but needs review ")).toBe("it preserves the fallback, but needs review");
  expect(decisionReason(null)).toBeNull();
});

it("previews a complete opening sentence without losing any conditions on older decisions", () => {
  const first = "Plan for a 1.5 hour session.";
  const context = first + " " + "Background information. ".repeat(15) + "Separate approval is required.";
  expect(decisionContext(context)).toEqual({ brief: first, background: context });
  expect(decisionContext(context + "\n\nAppendix.").background).toBe(context + "\n\nAppendix.");
});
