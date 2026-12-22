// One sent-state store per window, shared by every mounted Lead board panel
// (thread side panel and sidebar page). It holds delivery receipts in
// localStorage and tracks the sends in flight. A mark is
// keyed by decision id and lives while the board still asks that exact
// decision (same fingerprint); only the board dropping or changing the
// decision clears it.
import { decisionFingerprint, type Board, type Decision } from "@/lib/board";

export interface SentMark {
  fingerprint: string;
  phrase: string;
  sentAt: number;
  delivery?: "sent" | "queued" | "uncertain";
}
type SentMarks = Readonly<Record<string, SentMark>>;

export interface SentSnapshot {
  marks: SentMarks;
  /** Decision ids with a send in flight in this window. */
  inFlight: ReadonlySet<string>;
}

function load(key: string): SentMarks {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
    const marks: Record<string, SentMark> = {};
    for (const [id, value] of Object.entries(raw)) {
      const mark = value as Partial<SentMark> | null;
      if (
        typeof mark?.fingerprint === "string" &&
        typeof mark.phrase === "string" &&
        typeof mark.sentAt === "number" && Number.isFinite(new Date(mark.sentAt).getTime())
      ) {
        marks[id] = { fingerprint: mark.fingerprint, phrase: mark.phrase, sentAt: mark.sentAt,
          ...(mark.delivery === "sent" || mark.delivery === "queued" || mark.delivery === "uncertain" ? { delivery: mark.delivery } : {}) };
      }
    }
    return marks;
  } catch {
    return {};
  }
}

export class SentStore {
  private snapshot: SentSnapshot;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly key: string) {
    this.snapshot = { marks: load(key), inFlight: new Set() };
  }

  getSnapshot = (): SentSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) window.addEventListener("storage", this.onStorage);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) window.removeEventListener("storage", this.onStorage);
    };
  };

  /** Another window changed the marks. */
  private onStorage = (event: StorageEvent): void => {
    if (event.key === this.key) this.set({ ...this.snapshot, marks: load(this.key) });
  };

  /** The mark for this decision, if the board still asks exactly it. */
  markFor(decision: Decision, snapshot = this.snapshot): SentMark | null {
    const mark = this.markForKey(decision.id, decisionFingerprint(decision), snapshot);
    return mark?.delivery === "uncertain" ? null : mark;
  }

  // An interrupted request may have been accepted. Keep the question open,
  // but ask the user to check the thread before retrying, even after remount.
  unconfirmed(decision: Decision): boolean {
    return this.markForKey(decision.id, decisionFingerprint(decision))?.delivery === "uncertain";
  }

  recordUnconfirmed(decision: Decision, phrase: string): void {
    if (!this.markFor(decision)) this.markSentKey(decision.id, decisionFingerprint(decision), phrase, "uncertain");
  }

  /** The mark for an id, while its fingerprint is unchanged. Loops use ids that are not decisions. */
  markForKey(id: string, fingerprint: string, snapshot = this.snapshot): SentMark | null {
    const mark = snapshot.marks[id];
    return mark && mark.fingerprint === fingerprint ? mark : null;
  }

  /**
   * Claim the right to send for a decision. False when this window already
   * sent it or has a send in flight, so a second click anywhere sends nothing.
   */
  begin(decision: Decision): boolean {
    return this.beginKey(decision.id, decisionFingerprint(decision));
  }

  beginKey(id: string, fingerprint: string): boolean {
    const mark = this.markForKey(id, fingerprint);
    if (this.snapshot.inFlight.has(id) || (mark && mark.delivery !== "uncertain")) return false;
    this.set({ ...this.snapshot, inFlight: new Set(this.snapshot.inFlight).add(id) });
    return true;
  }

  end(decisionId: string): void {
    const inFlight = new Set(this.snapshot.inFlight);
    inFlight.delete(decisionId);
    this.set({ ...this.snapshot, inFlight });
  }

  markSent(decision: Decision, phrase: string, delivery?: "sent" | "queued"): void {
    this.markSentKey(decision.id, decisionFingerprint(decision), phrase, delivery);
  }

  markSentKey(id: string, fingerprint: string, phrase: string, delivery?: SentMark["delivery"]): void {
    const mark = { fingerprint, phrase, sentAt: Date.now(), ...(delivery ? { delivery } : {}) };
    this.write((marks) => ({ ...marks, [id]: mark }));
  }

  /** Drop marks for decisions the board no longer asks in the same form. */
  prune(board: Board): void {
    this.pruneKeys(new Map(board.decisions.map((d) => [d.id, decisionFingerprint(d)])));
  }

  /** Keep only the marks whose id is live with the same fingerprint. */
  pruneKeys(live: ReadonlyMap<string, string>): void {
    const stale = Object.entries(this.snapshot.marks).some(([id, mark]) => live.get(id) !== mark.fingerprint);
    if (!stale) return;
    this.write((marks) =>
      Object.fromEntries(Object.entries(marks).filter(([id, mark]) => live.get(id) === mark.fingerprint)),
    );
  }

  /** Read-modify-write against storage, so other windows' marks survive. */
  private write(change: (marks: SentMarks) => SentMarks): void {
    const marks = change({ ...load(this.key), ...this.snapshot.marks });
    try {
      localStorage.setItem(this.key, JSON.stringify(marks));
    } catch {
      // Storage full or blocked: the marks still hold in this window.
    }
    this.set({ ...this.snapshot, marks });
  }

  private set(snapshot: SentSnapshot): void {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener();
  }
}

const stores = new Map<string, SentStore>();

export function sentStore(key: string): SentStore {
  let store = stores.get(key);
  if (!store) {
    store = new SentStore(key);
    stores.set(key, store);
  }
  return store;
}

/** Tests only: forget every window store. */
export function resetSentStores(): void {
  stores.clear();
}
