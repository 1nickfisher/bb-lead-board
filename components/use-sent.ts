import { useCallback, useEffect, useSyncExternalStore } from "react";
import { experimental_usePluginId, useSdk } from "@get-bb/plugin-sdk/app";
import type { Board, Decision } from "@/lib/board";
import { sentStore, type SentMark } from "./sent-store";

export type { SentMark };

/** This window's shared sent state (see sent-store.ts), pruned against the panel's board. */
export function useSentMarks(board: Board | null) {
  const store = sentStore(`${experimental_usePluginId()}:sent`);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);

  useEffect(() => {
    if (board !== null) store.prune(board);
  }, [board, store]);

  const markFor = useCallback(
    (decision: Decision): SentMark | null => store.markFor(decision, snapshot),
    [store, snapshot],
  );

  return { store, markFor, inFlight: snapshot.inFlight };
}

/** Send as Nick and return the transport's accepted delivery state. */
export function useSendReceipt(leadThreadId: string) {
  const sdk = useSdk();
  return useCallback(
    async (text: string): Promise<"sent" | "queued"> => {
      const ack: unknown = await sdk.threads.send({
        threadId: leadThreadId,
        mode: "queue-if-active",
        input: [{ type: "text", text, mentions: [] }],
      });
      if (!ack || typeof ack !== "object" || !("ok" in ack) || ack.ok !== true ||
          !("delivery" in ack)) throw new Error("Lead message delivery was not accepted");
      if (ack.delivery === "sent") return "sent";
      if (ack.delivery === "queued" && "queuedMessage" in ack && ack.queuedMessage &&
          typeof ack.queuedMessage === "object" && "id" in ack.queuedMessage &&
          typeof ack.queuedMessage.id === "string" && ack.queuedMessage.id) return "queued";
      throw new Error("Lead message delivery was not accepted");
    },
    [sdk, leadThreadId],
  );
}

/** Existing void-returning send path for non-decision callers. */
export function useSendText(leadThreadId: string) {
  const sendReceipt = useSendReceipt(leadThreadId);
  return useCallback(async (text: string): Promise<void> => { await sendReceipt(text); }, [sendReceipt]);
}
