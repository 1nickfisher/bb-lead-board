// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { SentStore } from "./sent-store";
import { useSendReceipt, useSendText } from "./use-sent";

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@get-bb/plugin-sdk/app", () => ({ useSdk: () => ({ threads: { send } }) }));

beforeEach(() => { localStorage.clear(); send.mockReset(); });

it("persists accepted delivery without changing legacy marks", () => {
  localStorage.setItem("marks", JSON.stringify({ old: { fingerprint: "before", phrase: "old answer", sentAt: 1 } }));
  const store = new SentStore("marks");
  expect(store.markForKey("old", "before")).toEqual({ fingerprint: "before", phrase: "old answer", sentAt: 1 });
  store.markSentKey("queued", "current", "exact  phrase", "queued");
  expect(store.markForKey("queued", "current")?.delivery).toBe("queued");
  expect(store.markForKey("queued", "current")?.phrase).toBe("exact  phrase");
  const reopened = new SentStore("marks");
  expect(reopened.markForKey("queued", "current")?.delivery).toBe("queued");
  expect(reopened.markForKey("old", "before")?.delivery).toBeUndefined();
  reopened.markSentKey("sent", "current", "sent answer", "sent");
  expect(new SentStore("marks").markForKey("sent", "current")?.delivery).toBe("sent");
});

it("ignores malformed persisted delivery values", () => {
  localStorage.setItem("marks", JSON.stringify({ card: { fingerprint: "same", phrase: "answer", sentAt: 1, delivery: "failed" } }));
  expect(new SentStore("marks").markForKey("card", "same")).toEqual({ fingerprint: "same", phrase: "answer", sentAt: 1 });
});

it("returns accepted sent or queued receipts and keeps the ordinary wrapper void", async () => {
  const receipt = renderHook(() => useSendReceipt("thr_lead1"));
  send.mockResolvedValueOnce({ ok: true, delivery: "sent" });
  expect(await receipt.result.current("answer")).toBe("sent");
  send.mockResolvedValueOnce({ ok: true, delivery: "queued", queuedMessage: { id: "q1" } });
  expect(await receipt.result.current("another answer")).toBe("queued");
  expect(send).toHaveBeenCalledWith({ threadId: "thr_lead1", mode: "queue-if-active",
    input: [{ type: "text", text: "another answer", mentions: [] }] });
  const ordinary = renderHook(() => useSendText("thr_lead1"));
  send.mockResolvedValueOnce({ ok: true, delivery: "sent" });
  expect(await ordinary.result.current("plain message")).toBeUndefined();
});

it.each([
  null,
  { ok: false, delivery: "sent" },
  { ok: true, delivery: "unknown" },
  { ok: true, delivery: "queued" },
  { ok: true, delivery: "queued", queuedMessage: { id: "" } },
])("rejects malformed or failed send ACK %j", async (ack) => {
  const receipt = renderHook(() => useSendReceipt("thr_lead1"));
  send.mockResolvedValueOnce(ack);
  await expect(receipt.result.current("answer")).rejects.toThrow("delivery was not accepted");
});
