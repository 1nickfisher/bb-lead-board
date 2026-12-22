import { createContext, useContext, useEffect, useRef, useState } from "react";
import { decisionFingerprint, type Board, type Decision } from "@/lib/board";
import { shortHash } from "@/lib/hash";
import { replyTarget } from "@/lib/reply";
import { appendText, useDraft } from "./drafts";

interface ReplyControls {
  targetId: string | null;
  open(decision: Decision, spoken?: string): void;
  close(): void;
}

export const DecisionReplyContext = createContext<ReplyControls | null>(null);
export const useDecisionReply = () => useContext(DecisionReplyContext);

export interface ComposerReply {
  draftKey: string;
  title: string;
  reference: string;
  draft: string;
  setDraft(update: (previous: string) => string): void;
  changed: boolean;
  close(): void;
}

// Pin the question the user actually selected. Paging or answering another
// card must never silently retarget a draft. Keep each revision independent.
export function useReplyController(board: Board | null) {
  const [selection, setSelection] = useState<{ question: Decision; spoken?: string } | null>(null);
  const question = selection?.question;
  const target = question ? replyTarget({ kind: "decision", decision: question }) : null;
  const fingerprint = question && decisionFingerprint(question);
  const draftKey = target && fingerprint ? target.draftKey + ":" + shortHash(fingerprint) : "no-decision";
  const [draft, setDraft] = useDraft(draftKey);
  const changed = !board?.decisions.some(item => item.id === question?.id && decisionFingerprint(item) === fingerprint);
  const applied = useRef<typeof selection>(null);
  useEffect(() => {
    if (!selection?.spoken || applied.current === selection) return;
    applied.current = selection;
    setDraft(value => appendText(value, selection.spoken!));
  }, [selection, setDraft]);
  const close = () => setSelection(current => current === selection ? null : current);
  const controls: ReplyControls = {
    targetId: changed ? null : question?.id ?? null,
    open: (decision, spoken) => setSelection({ question: decision, spoken }),
    close,
  };
  const reply: ComposerReply | null = question && target ? {
    title: question.title, reference: target.reference, draft, setDraft, close,
    changed, draftKey,
  } : null;
  return { controls, reply };
}
