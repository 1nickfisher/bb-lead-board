import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { experimental_usePluginId, useBbNavigate, useSdk } from "@get-bb/plugin-sdk/app";
import "./lead-conversation.css";

type Chat = { id: string; kind: "conversation"; role: "user" | "assistant"; text: string; turnId: string | null; sourceSeqStart: number; initiator?: string; senderThreadId?: string | null; systemMessageKind?: string; mentions?: { resource?: { kind?: string } }[]; turnRequest?: { kind?: string; status?: string } | null };
type Turn = { kind: "turn"; turnId: string; status: string; children?: unknown[] | null };
type Receipt = { key: number; text: string; state: "sending" | "queued" | "retrying" | "failed" | "sent" | "uncertain" | "resolved"; queuedId?: string; afterSeq: number; resolvedRowId?: string };
type BoardQueueRow = { id: string; state: string; text: string };
const LIMIT = 12;
// Timeline conversation rows do not expose dispatch origin. CLI tells can look like
// ordinary user messages, so recognize only known generated message envelopes.
const automatedPost = /^\s*(?:\[bb (?:automation due|message from thread):[^\]]+\]|weekly security review: [^\n]+ (?:report attached to |reviewer finished without a security report|blocked for 7 days:)|red ci: [^\n]+\r?\nhttps?:\/\/)/i;
const parkedDailyReport = /^Parked work daily report \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\r?\nFor (?:the lead|private steward review)\r?\n- (?:Ready:|Past reviewBy:|Orphan:|Unknown:|No ready, overdue or orphan records\.)/;
const parkedWeeklyDigest = /^Parked work weekly digest \d{4}-W\d{2}\r?\nFor (?:the lead|private steward review)\r?\n- (?:(?:\[Needs Nick\] )?[A-Z][A-Z0-9]{0,9}-[1-9][0-9]*:|No park records\.)/;

const clydeNotice = /^(?:Steer )?Clyde(?: audit:| re-review failed:| poster mismatch:| approved| repost| could not post|'s second reviewer could not launch for) ROC #\d+ at [a-f0-9]{7,64}\b/i;
const expediteNotice = /\nFull report \(\d+ open, \d+ not named here\): [^\r\n]*\/expedite-report\.txt\s*$/;
const reviewNotice = /^Factory review `thr_[a-z0-9]+` for [A-Z][A-Z0-9]+-\d+ at `[a-f0-9]{7,64}` /;
// Routine recovery notices remain in Full thread. Keep failures and human questions visible.
const recoveryNotice = /^uptime: [^\r\n]+ recovered \(HTTP \d{3}\) https?:\/\/\S+\s*$/;
const notices = [recoveryNotice, automatedPost, parkedDailyReport, parkedWeeklyDigest, clydeNotice, expediteNotice, reviewNotice];

function isChatRequest(row: Chat) {
  return row.initiator === "user" && row.senderThreadId == null &&
    row.systemMessageKind === "unlabeled" && row.turnRequest?.kind === "message" &&
    row.turnRequest.status !== "rejected" &&
    !row.mentions?.some((mention) => mention.resource?.kind === "command") &&
    !notices.some((pattern) => pattern.test(row.text.trimStart()));
}

function conversation(rows: unknown[]) {
  const chats: Chat[] = [];
  const completed = new Set<string>();
  const visit = (items: unknown[]) => {
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const row = item as Chat | Turn;
      if (row.kind === "conversation" && typeof row.text === "string") chats.push(row);
      if (row.kind === "turn") {
        if (row.status === "completed") completed.add(row.turnId);
        if (Array.isArray(row.children)) visit(row.children);
      }
    }
  };
  visit(rows);
  const ordered = [...new Map(chats.map((row) => [row.id, row])).values()].sort((a, b) => a.sourceSeqStart - b.sourceSeqStart);
  const requests = ordered.filter((row) => row.role === "user");
  const users = requests.filter(isChatRequest);
  const entries = users.slice(-LIMIT).map((user) => {
    const uniqueTurn = user.turnId && requests.filter((row) => row.turnId === user.turnId).length === 1;
    // Turn identity, rather than adjacency, prevents a background reply from being paired with Nick's message.
    const answers = uniqueTurn && user.turnId && completed.has(user.turnId) ? ordered.filter((row) => row.role === "assistant" && row.turnId === user.turnId && row.sourceSeqStart > user.sourceSeqStart) : [];
    return { id: user.id, user: user.text, answer: answers.at(-1)?.text };
  });
  return { entries, users };
}

/** Include nested turn children and full sequence ranges in the send watermark. */
function latestSequence(rows: unknown[]): number {
  let latest = 0;
  const visit = (items: unknown[]) => {
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const row = item as { sourceSeqStart?: unknown; sourceSeqEnd?: unknown; children?: unknown };
      if (typeof row.sourceSeqStart === "number") latest = Math.max(latest, row.sourceSeqStart);
      if (typeof row.sourceSeqEnd === "number") latest = Math.max(latest, row.sourceSeqEnd);
      if (Array.isArray(row.children)) visit(row.children);
    }
  };
  visit(rows);
  return latest;
}

/** Match each accepted receipt to at most one observed user row. */
function reconcileReceipts(receipts: Receipt[], users: Chat[]): Receipt[] {
  const used = new Set(receipts.map((receipt) => receipt.resolvedRowId).filter((id): id is string => !!id));
  return receipts.map((receipt) => {
    if (receipt.resolvedRowId) return receipt;
    const match = users.find((row) => row.text === receipt.text && row.sourceSeqStart > receipt.afterSeq && !used.has(row.id));
    if (!match) return receipt;
    used.add(match.id);
    return { ...receipt, state: "resolved" as const, resolvedRowId: match.id };
  });
}

/** Compact thread preview and send path for the global composer. */
export function useLeadConversation(threadId: string, enabled: boolean): { send: (text: string) => Promise<void>; push: (text: string) => Promise<"sent" | "queued">; timeline: ReactNode; leadPending: boolean | null; hasMessages: boolean } {
  const sdk = useSdk();
  const pluginId = experimental_usePluginId();
  const navigate = useBbNavigate();
  const [rows, setRows] = useState<unknown[]>([]);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [error, setError] = useState(false);
  const [pluginQueueRows, setPluginQueueRows] = useState<BoardQueueRow[]>([]);
  const [pushingQueueIds, setPushingQueueIds] = useState<Set<string>>(new Set());
  const [queuePushError, setQueuePushError] = useState<string | null>(null);
  const pushingRef = useRef(new Set<string>());
  const promotedRef = useRef(new Set<string>());
  const refreshRef = useRef<() => void>(() => {});
  const generation = useRef(0);
  const counter = useRef(0);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  useEffect(() => {
    if (!enabled || !threadId) { setRows([]); setReceipts([]); setError(false); setPluginQueueRows([]); return; }
    const current = ++generation.current;
    promotedRef.current.clear();
    setRows([]);
    setReceipts([]);
    setError(false);
    setPluginQueueRows([]);
    let disposed = false;
    let loading = false;
    let again = false;
    const refresh = async () => {
      if (loading) { again = true; return; }
      if (typeof sdk.threads.timeline !== "function") return;
      loading = true;
      try {
        const result = await sdk.threads.timeline({ threadId, segmentLimit: "8", includeNestedRows: "true" });
        if (!disposed && current === generation.current) {
          setRows(Array.isArray(result?.rows) ? result.rows : []);
          setError(false);
          const seen = conversation(result.rows).users;
          setReceipts((prev) => reconcileReceipts(prev, seen));
          if (typeof sdk.threads.queuedMessages?.list === "function") {
            try {
              const list = await sdk.threads.queuedMessages.list({ threadId });
              if (!disposed && current === generation.current) {
                const byId = new Map(list.map((item) => [item.id, item]));
                setPluginQueueRows(list.filter((item) => item.originPluginId === pluginId && item.initiator === "user" && item.senderThreadId == null && !promotedRef.current.has(item.id))
                  .map((item) => ({ id: item.id, state: item.state, text: item.content?.filter((part) => part.type === "text").map((part) => part.text).join("\n") ?? "" })));
                setReceipts((prev) => prev.map((item) => {
                  if (!item.queuedId || item.state === "resolved") return item;
                  const row = byId.get(item.queuedId);
                  if (row?.state === "failed_exhausted") return { ...item, state: "failed" };
                  if (row?.state === "failed_retrying") return { ...item, state: "retrying" };
                  if (row && (item.state === "queued" || item.state === "retrying")) return { ...item, state: "queued" };
                  if (!row && (item.state === "queued" || item.state === "retrying")) return { ...item, state: "uncertain" };
                  return item;
                }));
              }
            } catch { /* Retain accepted receipt if queue inspection fails. */ }
          }
        }
      } catch {
        if (!disposed && current === generation.current) setError(true);
      } finally {
        loading = false;
        if (again && !disposed) { again = false; void refresh(); }
      }
    };
    refreshRef.current = () => { void refresh(); };
    void refresh();
    let unsubscribe = () => {};
    let reconnect = () => {};
    if (typeof sdk.subscribe === "function") {
      try { unsubscribe = sdk.subscribe({ event: "thread:changed", threadId, callback: () => void refresh() }); } catch { /* Keep the composer available if realtime is unavailable. */ }
      try { reconnect = sdk.subscribe({ event: "realtime:connection", callback: (event) => { if (event.state === "connected" && event.reconnected) void refresh(); } }); } catch { /* The initial bounded read still works. */ }
    }
    return () => { disposed = true; generation.current++; refreshRef.current = () => {}; unsubscribe(); reconnect(); };
  }, [sdk, threadId, enabled, pluginId]);

  const dispatch = useCallback(async (text: string, push: boolean): Promise<"sent" | "queued"> => {
    if ((!enabled && !push) || !threadId) throw new Error("Lead conversation is unavailable");
    const trimmed = text.trim();
    if (!trimmed) throw new Error("Message is empty");
    const key = ++counter.current;
    const afterSeq = latestSequence(rowsRef.current);
    setReceipts((prev) => [...prev, { key, text: trimmed, state: "sending" as const, afterSeq }].slice(-LIMIT));
    try {
      const result = await sdk.threads.send({ threadId, mode: push ? "steer-if-active" : "queue-if-active", input: [{ type: "text", text: trimmed, mentions: [] }] });
      if (result.delivery !== "queued" && result.delivery !== "sent") throw new Error("Unexpected send response");
      setReceipts((prev) => prev.map((item) => item.key === key && item.state !== "resolved" && item.state !== "failed" && item.state !== "retrying" ? { ...item, state: result.delivery === "queued" ? "queued" : "sent", queuedId: result.delivery === "queued" ? result.queuedMessage.id : undefined } : item));
      refreshRef.current();
      return result.delivery;
    } catch (cause) {
      setReceipts((prev) => prev.map((item) => item.key === key && item.state !== "resolved" ? { ...item, state: "uncertain" } : item));
      throw cause;
    }
  }, [sdk, threadId, enabled]);
  const send = useCallback(async (text: string) => { await dispatch(text, false); }, [dispatch]);
  const push = useCallback((text: string) => dispatch(text, true), [dispatch]);

  const pushQueued = useCallback(async (queuedMessageId: string) => {
    if (!enabled || !threadId || pushingRef.current.has(queuedMessageId) || promotedRef.current.has(queuedMessageId)) return;
    pushingRef.current.add(queuedMessageId);
    setPushingQueueIds(new Set(pushingRef.current));
    setQueuePushError(null);
    let attempted = false;
    try {
      // Recheck ownership and state immediately before promoting the exact row.
      const rows = await sdk.threads.queuedMessages.list({ threadId });
      const row = rows.find((item) => item.id === queuedMessageId && item.originPluginId === pluginId && item.initiator === "user" && item.senderThreadId == null && item.state === "queued");
      if (!row) throw new Error("This board message is no longer queued. Check the Lead thread.");
      attempted = true;
      const result = await sdk.threads.queuedMessages.send({ threadId, queuedMessageId, mode: "steer" });
      if (result.delivery !== "sent" && result.delivery !== "queued") throw new Error("Unexpected push response");
      if (result.delivery === "sent") {
        promotedRef.current.add(queuedMessageId);
        setPluginQueueRows((prev) => prev.filter((item) => item.id !== queuedMessageId));
        setReceipts((prev) => prev.map((item) => item.queuedId === queuedMessageId ? { ...item, state: "sent" } : item));
      }
      refreshRef.current();
    } catch (cause) {
      setQueuePushError(attempted ? "Push unconfirmed. Check the Lead thread before retrying." : cause instanceof Error ? cause.message : "Cannot push this message. Check the Lead thread.");
      if (attempted) setReceipts((prev) => prev.map((item) => item.queuedId === queuedMessageId ? { ...item, state: "uncertain" } : item));
    } finally {
      pushingRef.current.delete(queuedMessageId);
      setPushingQueueIds(new Set(pushingRef.current));
    }
  }, [sdk, threadId, enabled, pluginId]);

  const { entries, users } = conversation(rows);
  const visibleReceipts = reconcileReceipts(receipts, users);
  const visibleUserIds = new Set(entries.map((entry) => entry.id));
  const pending = visibleReceipts.filter((item) => !item.resolvedRowId || !visibleUserIds.has(item.resolvedRowId));
  const otherPluginQueue = pluginQueueRows.filter((row) => !receipts.some((receipt) => receipt.queuedId === row.id));
  const pluginQueued = otherPluginQueue.filter((row) => row.state !== "failed_exhausted").length;
  const pluginFailed = otherPluginQueue.filter((row) => row.state === "failed_exhausted").length;
  const needsThread = error || entries.some((entry) => !entry.answer) || pluginQueued > 0 || pluginFailed > 0 || pending.some((item) => item.state === "uncertain" || item.state === "resolved" || item.state === "failed");
  const timeline = <section className="lb-conversation" aria-label="Recent conversation">
    {entries.map((entry) => <div className="lb-conversation-pair" key={entry.id}><p className="lb-conversation-user">{entry.user}</p>{entry.answer ? <p className="lb-conversation-answer">{entry.answer}</p> : null}</div>)}
    {pending.map((item) => <div className="lb-conversation-pair" key={`receipt-${item.key}`}><p className="lb-conversation-user">{item.text}</p><p className="lb-conversation-state">{item.state === "sending" ? "Sending…" : item.state === "queued" ? "Queued for the lead" : item.state === "retrying" ? "Queue retrying · open thread for details" : item.state === "failed" ? "Queue failed · open thread for details" : item.state === "sent" ? "Sent · reply pending" : item.state === "resolved" ? "Sent · conversation in full thread" : "Delivery unconfirmed · check thread before retrying"}</p>{item.queuedId && item.state === "queued" && pluginQueueRows.some((row) => row.id === item.queuedId && row.state === "queued") && <button className="lb-conversation-push" type="button" disabled={pushingQueueIds.has(item.queuedId)} onClick={() => void pushQueued(item.queuedId!)}>{pushingQueueIds.has(item.queuedId) ? "Pushing…" : "Push now"}</button>}</div>)}
    {otherPluginQueue.filter((row) => row.state === "queued").map((row) => <div className="lb-conversation-pair" key={`queue-${row.id}`}><p className="lb-conversation-user">{row.text || "Board message"}</p><p className="lb-conversation-state">Queued from this board</p><button className="lb-conversation-push" type="button" disabled={pushingQueueIds.has(row.id)} onClick={() => void pushQueued(row.id)}>{pushingQueueIds.has(row.id) ? "Pushing…" : "Push now"}</button></div>)}
    {pluginQueued > 0 && !otherPluginQueue.some((row) => row.state === "queued") && <p className="lb-conversation-state">{pluginQueued} queued from this board · Open thread for details</p>}
    {pluginFailed > 0 && <p className="lb-conversation-error" role="status">{pluginFailed} queue item failed on this board · Open thread for details</p>}
    {queuePushError && <p className="lb-conversation-error" role="status">{queuePushError}</p>}
    {error && <p className="lb-conversation-error" role="status">Conversation preview unavailable.</p>}
    {needsThread && <button className="lb-conversation-open" type="button" onClick={() => navigate.toThread(threadId)}>Open full Lead thread</button>}
  </section>;
  const lastTurn = rows.filter((row): row is Turn => !!row && (row as Turn).kind === "turn").at(-1);
  const leadPending = !error && lastTurn?.status === "pending" ? true : null;
  return { send, push, timeline, leadPending, hasMessages: entries.length > 0 || pending.length > 0 || pluginQueued > 0 || pluginFailed > 0 || error };
}
