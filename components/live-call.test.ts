import { describe, expect, it } from "vitest";
import { parseCallMessage } from "./live-call";

const packet = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

describe("live call packets", () => {
  it("accepts only supported messages and navigation targets", () => {
    expect(parseCallMessage(packet({ type: "ready" }))).toEqual({ type: "ready" });
    expect(parseCallMessage(packet({ type: "navigate", target: "activity" }))).toEqual({ type: "navigate", target: "activity" });
    expect(parseCallMessage(packet({ type: "navigate", target: "settings" }))).toBeNull();
    expect(parseCallMessage(packet({ type: "execute", command: "send" }))).toBeNull();
  });

  it("rejects oversized drafts and malformed packets", () => {
    expect(parseCallMessage(packet({ type: "draft", text: "  Review this  " }))).toEqual({ type: "draft", text: "Review this" });
    expect(parseCallMessage(packet({ type: "draft", text: "x".repeat(2001) }))).toBeNull();
    expect(parseCallMessage(packet({ type: "draft", text: "  " }))).toBeNull();
    expect(parseCallMessage(new Uint8Array([0xff]))).toBeNull();
  });
});
