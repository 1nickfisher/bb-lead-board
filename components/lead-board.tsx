import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  useBbNavigate,
  useRpc,
  useSettings,
  type PluginNavPanelProps,
  type PluginThreadPanelProps,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import {
  BOARD_LIMITS,
  clip,
  decisionFingerprint,
  canSend,
  needsConfirmation,
  type Board,
  type Decision,
  type DecisionOption,
} from "@/lib/board";
import { isReady, notConfiguredMessage, resolveConfig, type ReadyConfig } from "@/lib/config";
import { freshness } from "@/lib/freshness";
import { loopsFromLocation, projectFromLocation, projectName, projectSlice } from "@/lib/views";
import type { serverContract } from "@/lib/voice-contract";
import { BoardHostContext } from "./board-link";
import { useLeadConversation } from "./lead-conversation";
import { WorkTree } from "./work-tree";
import { LiveCall } from "./live-call";
import { DecisionReplyContext, useReplyController } from "./decision-reply";
import { DecisionDeck } from "./decision-deck";
import { Glyph } from "./glyphs";
import {
  ActivityDrawerBody,
  OverviewDrawerBody,
  type DecisionHandlers,
} from "./sections";
import { ownsShortcut, registerBoard } from "./shortcut-owner";
import { CornerBar, LeadComposer, StageDrawer, type DrawerKind } from "./stage-chrome";
import { useSound } from "./sound";
import { attentionCount } from "@/lib/loops";
import { LoopsPage } from "./loops";
import { useBoard, useLoops, useNow } from "./use-board";
import { useNewDecisions } from "./use-new-decisions";
import { useSendReceipt, useSendText, useSentMarks } from "./use-sent";
import { IconButton, SpeakerProvider, VoiceButtons, VoiceNote, VoicePicker } from "./voice";
import "./lead-board.css";

const RISK_LABEL: Record<Decision["risk"], string> = {
  none: "",
  staging: "Staging",
  production: "Production",
  money: "Money",
  security: "Security",
  unknown: "Unrecognised-risk",
};

interface PendingChoice {
  decision: Decision;
  option: DecisionOption;
}

/** Which view is showing: the home page (null) or one project. */
export interface ViewControl {
  project: string | null;
  setProject(id: string | null): void;
  /** The Loops page (`loops`) or its 7-day review (`review`); null on the board. */
  loops: "loops" | "review" | null;
  setLoops(view: "loops" | "review" | null): void;
}

/** The side panel keeps its view in memory; the sidebar page keeps it in the URL. */
export function LeadBoard({ view }: Partial<PluginThreadPanelProps> & { view?: ViewControl }) {
  const { values, isLoading } = useSettings();
  if (isLoading) {
    return (
      <div className="lb">
        <header className="lb-hdr">
          <h2>Lead board</h2>
        </header>
        <div className="lb-empty" role="status">
          Loading the board…
        </div>
      </div>
    );
  }
  const config = resolveConfig(values);
  if (!isReady(config)) {
    return (
      <div className="lb">
        <header className="lb-hdr">
          <h2>Lead board</h2>
        </header>
        <div className="lb-empty" role="status">
          {notConfiguredMessage(config.missing)}
        </div>
      </div>
    );
  }
  if (view?.loops) return <LoopsPage config={config} screen={view.loops} onNavigate={view.setLoops} />;
  return <LoadedBoard key={[config.hostId, config.path, config.leadThreadId].join(":")} config={config} view={view} />;
}

/** The pending choice, if the board still asks exactly that question. */
function liveChoice(board: Board | null, choice: PendingChoice | null): PendingChoice | null {
  if (board === null || choice === null) return null;
  const fingerprint = decisionFingerprint(choice.decision);
  const decision = board.decisions.find(
    (candidate) => candidate.id === choice.decision.id && decisionFingerprint(candidate) === fingerprint,
  );
  const option = decision?.options.find((candidate) => candidate.phrase === choice.option.phrase);
  return decision && option ? { decision, option } : null;
}

function LoadedBoard({ config, view }: { config: ReadyConfig; view?: ViewControl }) {
  const page = view !== undefined;
  const conversation = useLeadConversation(config.leadThreadId, page);
  const [callActive, setCallActive] = useState(false);
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const deck = useRef<{ step(delta: number): void }>(null);
  const [localProject, setLocalProject] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const project = view ? view.project : localProject;
  const setProject = view ? view.setProject : setLocalProject;
  const navigate = useBbNavigate();
  const { board, error, loading, refresh } = useBoard(config.hostId, config.path);
  const loops = useLoops(config.hostId, config.path, view !== undefined);
  const forced = useForceRefresh(refresh);
  const now = useNow();
  const sent = useSentMarks(board);
  const { controls, reply } = useReplyController(board);
  // Keep the full feed for receipts and re-asks. Counts and the spoken
  // briefing should use exactly the outstanding questions in the deck.
  const waitingBoard = board ? { ...board, decisions: board.decisions.filter(d => !sent.markFor(d)) } : null;
  const highlighted = useNewDecisions(board);
  const [pending, setPending] = useState<PendingChoice | null>(null);
  const [drawer, setDrawer] = useState<DrawerKind>(null);
  const confirmable = liveChoice(board, pending);
  const loaded = board !== null;
  // A drawer shows only over a loaded board, so only then is anything behind it inert.
  const drawerShown = loaded && drawer !== null;
  // This board's claim on window shortcuts: only the board a key press starts in acts on it (shortcut-owner).
  const shortcutOwner = useRef(Symbol("lead-board")).current;
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => registerBoard(shortcutOwner, root.current!), [shortcutOwner]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!loaded || !ownsShortcut(shortcutOwner, event)) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "b") {
        event.preventDefault();
        setDrawer((current) => (current === "overview" ? null : "overview"));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [shortcutOwner, loaded]);

  const toggleDrawer = useCallback((kind: Exclude<DrawerKind, null>) => {
    setDrawer((current) => (current === kind ? null : kind));
  }, []);

  const openProject = useCallback(
    (id: string) => {
      setProject(id);
      setDrawer(null);
    },
    [setProject],
  );

  const goHome = useCallback(() => {
    setProject(null);
    setDrawer(null);
  }, [setProject]);

  useEffect(() => {
    if (pending !== null && confirmable === null) {
      setPending(null);
      toast.info("That decision changed on the board. Check it again before answering.");
    }
  }, [pending, confirmable]);

  const sendText = useSendText(config.leadThreadId);
  const sendAnswer = useSendReceipt(config.leadThreadId);

  const send = useCallback(
    async ({ decision, option }: PendingChoice) => {
      // Never send an altered phrase; begin() refuses if any panel in this
      // window already sent this decision or is sending it.
      if (!canSend(decision) || !sent.store.begin(decision)) return;
      try {
        const delivery = await sendAnswer(option.phrase);
        sent.store.markSent(decision, option.phrase, delivery);
        toast.success(delivery === "queued" ? "Answer queued for Lead." : "Answer sent to Lead.");
      } catch {
        sent.store.recordUnconfirmed(decision, option.phrase);
        toast.error("Delivery unconfirmed. Check the full Lead thread before retrying.");
      } finally {
        sent.store.end(decision.id);
      }
    },
    [sendAnswer, sent.store],
  );

  const choose = (decision: Decision, option: DecisionOption) => {
    if (!canSend(decision)) return;
    if (needsConfirmation(decision) || sent.store.unconfirmed(decision)) setPending({ decision, option });
    else void send({ decision, option });
  };

  // Explain asks a question; it answers nothing, so it needs no confirmation.
  const explain = useCallback(
    async (phrase: string) => {
      try {
        await sendText(phrase);
        toast.success("Asked the lead to explain.");
      } catch (cause) {
        toast.error(`Not sent: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
    },
    [sendText],
  );

  const handlers: DecisionHandlers = {
    inFlight: sent.inFlight,
    sentFor: sent.markFor,
    onChoose: choose,
    onExplain: explain,
    onSendText: sendText,
    voice: config.voice && !callActive,
    highlighted,
  };
  const fresh = board ? freshness(board, now) : null;
  const activeSlice = board && project !== null ? projectSlice(board, project) : null;
  const activeProjectTitle = activeSlice ? (activeSlice.project?.name ?? project) : null;
  const visibleDecisions = activeSlice ? activeSlice.decisions : (board?.decisions ?? []);
  const loopsAttention = view ? (loops.value ? attentionCount(loops.value) : null) : undefined;
  const loopsControl = view
    ? {
        attention: loopsAttention ?? null,
        onOpen: () => {
          setDrawer(null);
          view.setLoops("loops");
        },
      }
    : undefined;

  const welcome = page && !reply && board !== null && !visibleDecisions.some(d => !sent.markFor(d)) && !conversation.hasMessages;
  const content = (
    <BoardHostContext.Provider value={config.hostId}>
    <div
      ref={root}
      className={"lb lb-root lb-stage-shell" + (page ? " lb-chat-page" : "") + (welcome ? " lb-welcome" : "")}
      // Focusable, so a click anywhere in the board puts keyboard focus (and so its shortcuts) inside it.
      tabIndex={-1}
    >
      {/* Behind an open drawer every control is inert, so keyboard focus cannot reach Send or a decision. */}
      <div className="lb-stage-behind" inert={drawerShown}>
      <header className="lb-hdr lb-stage-hdr">
        <div className="lb-stage-title">
          <h2>{page && <span className="lb-brand" aria-hidden="true"><i /><i /><i /></span>}Lead board</h2>
          {project !== null && activeProjectTitle ? (
            <button type="button" className="lb-back lb-stage-crumb" onClick={goHome}>
              <Glyph name="back" />
              All projects · {clip(activeProjectTitle, BOARD_LIMITS.project.name)}
            </button>
          ) : null}
        </div>
        <div className="lb-hdr-side">
          <span className="lb-muted" data-testid="freshness">{fresh ? fresh.label : loading ? "loading…" : ""}</span>
          <span className="lb-hdr-btns">
            <SoundToggle />
            {page ? (
              <button className="lb-thread-link" type="button" onClick={() => navigate.toThread(config.leadThreadId)}>Full thread</button>
            ) : (
              <IconButton label="Open full Lead board" onClick={() => navigate.toPluginPanel("board")}>
                <Icon name="Maximize2" className="size-4" />
              </IconButton>
            )}
            {config.voice && !callActive ? (
              <VoiceButtons board={waitingBoard} onNote={page ? undefined : (text) => setNote((previous) => (previous ? `${previous} ${text}` : text))} />
            ) : null}
            <IconButton
              label={forced.running ? "Rebuilding the board…" : "Refresh the board"}
              aria-busy={forced.running}
              data-testid="refresh-board"
              onClick={forced.force}
            >
              <Icon name="RefreshCw" className={forced.running ? "size-4 lb-spin" : "size-4"} />
            </IconButton>
          </span>
        </div>
      </header>

      <SoundHint />
      {page && board && <WorkTree board={board} project={project} lead={config.leadThreadId}
        pending={conversation.leadPending} stale={!!error || !!fresh?.stale} now={now} />}

      {error !== null ? (
        <div className="lb-banner lb-banner-error" role="alert">
          {error}
          {board ? " Showing the last board read." : null}
        </div>
      ) : null}

      {forced.problem !== null ? (
        <div className="lb-banner lb-banner-error" role="status" data-testid="refresh-error">
          {forced.problem}
          {board ? " Showing the last board read." : null}
        </div>
      ) : null}

      {board && fresh?.stale ? <StaleBanner board={board} minutes={fresh.staleMinutes} /> : null}

      {config.voice ? <VoicePicker /> : null}
      {note !== null ? (
        <VoiceNote text={note} onChange={setNote} onDiscard={() => setNote(null)} onSend={sendText} />
      ) : null}

      <main className="lb-stage-main">
        {board === null ? (
          loading ? (
            <div className="lb-empty" role="status">
              Loading the board…
            </div>
          ) : null
        ) : (
          <>
            {project !== null && activeSlice?.project === null ? (
              <p className="lb-muted lb-stage-missing">The board does not list this project.</p>
            ) : null}
            {welcome && <div className="lb-welcome-copy" data-testid="stage-empty">
              <h1>What should we work on?</h1>
              <p>All clear. <span>Nothing needs you right now.</span></p>
            </div>}
            <DecisionReplyContext.Provider value={page ? controls : null}>
            <DecisionDeck
              key={project}
              project={project}
              showEmpty={!page}
              stepRef={deck}
              board={board}
              decisions={visibleDecisions}
              now={now}
              showProject={project === null && board.schema === 2}
              handlers={handlers}
              shortcutOwner={shortcutOwner}
              shortcutsEnabled={drawer === null && confirmable === null}
            />
            </DecisionReplyContext.Provider>
          </>
        )}
        {page && conversation.hasMessages && <div className="lb-chat-scroll">{conversation.timeline}</div>}
      </main>
      </div>

      {page || board !== null ? (
        <div className="lb-stage-foot">
          <div className="lb-chat-controls">
            <div className="lb-compose-wrap" inert={drawerShown}>
              <LeadComposer reply={page ? reply : null} voice={config.voice && !callActive} page={page} prompts={welcome}
                onSend={page ? conversation.send : sendText} onPush={conversation.push} suggestion={suggestion}
                clearSuggestion={() => setSuggestion(null)} />
            </div>
            {page && config.geminiLive && <div className="lb-call-wrap" inert={drawerShown && !callActive}>
              <LiveCall onDraft={setSuggestion} onActiveChange={setCallActive} onNavigate={(target) => {
                if (!board || confirmable) return;
                if (target === "next" || target === "previous") {
                  setDrawer(null);
                  deck.current?.step(target === "next" ? 1 : -1);
                } else setDrawer(target === "close" ? null : target);
              }} />
            </div>}
          </div>
          {waitingBoard && <div className="lb-corner-wrap" inert={drawerShown}>
          <CornerBar
            compact={page}
            board={waitingBoard}
            projectId={project}
            now={now}
            drawer={drawer}
            onToggleDrawer={toggleDrawer}
            loopsAttention={loopsAttention}
          />
          </div>}
        </div>
      ) : null}

      {waitingBoard !== null && drawer === "overview" ? (
        <StageDrawer
          title={project !== null && activeProjectTitle ? clip(activeProjectTitle, BOARD_LIMITS.project.name) : "Workspace overview"}
          testId="drawer-overview"
          onClose={() => setDrawer(null)}
        >
          <OverviewDrawerBody
            board={waitingBoard}
            projectId={project}
            now={now}
            onOpenProject={openProject}
            onHome={goHome}
            loops={loopsControl}
            onOpenLeadThread={() => {
              setDrawer(null);
              navigate.toThread(config.leadThreadId);
            }}
          />
        </StageDrawer>
      ) : null}

      {waitingBoard !== null && drawer === "activity" ? (
        <StageDrawer
          title={project !== null && activeProjectTitle ? `${clip(activeProjectTitle, BOARD_LIMITS.project.name)} activity` : "Activity"}
          testId="drawer-activity"
          onClose={() => setDrawer(null)}
        >
          <ActivityDrawerBody board={waitingBoard} projectId={project} now={now} handlers={handlers} />
        </StageDrawer>
      ) : null}

      <Dialog open={confirmable !== null} onOpenChange={(open) => (open ? null : setPending(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {confirmable && sent.store.unconfirmed(confirmable.decision)
                ? "Check the Lead thread before retrying"
                : confirmable
                ? `${RISK_LABEL[confirmable.decision.risk]} decision: send your answer?`
                : "Send your answer?"}
            </DialogTitle>
            <DialogDescription>
              {confirmable ? (
                <>
                  {sent.store.unconfirmed(confirmable.decision) && (
                    <strong>The previous answer may have arrived. Only send again if it is missing from the thread and queue. </strong>
                  )}
                  This posts <span className="lb-phrase">"{confirmable.option.phrase}"</span> to the lead
                  thread as your message, for "{clip(confirmable.decision.title, BOARD_LIMITS.decision.title)}".
                  {confirmable.decision.context?.trim() && (
                    <span className="lb-confirm-context" tabIndex={0}>{confirmable.decision.context}</span>
                  )}
                </>
              ) : null}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPending(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                const choice = liveChoice(board, pending);
                setPending(null);
                if (choice) void send(choice);
              }}
            >
              Send
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
    </BoardHostContext.Provider>
  );
  return config.voice ? <SpeakerProvider>{content}</SpeakerProvider> : content;
}

/**
 * The header's refresh: re-read board.json at once, ask the board host to
 * rebuild the feed (the server allows one rebuild per 15 seconds), then read
 * again. A failure is shown and the last good board stays.
 */
function useForceRefresh(refresh: () => void) {
  const rpc = useRpc<typeof serverContract>();
  const [running, setRunning] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const busy = useRef(false);
  const force = useCallback(() => {
    refresh();
    if (busy.current) return;
    busy.current = true;
    setRunning(true);
    Promise.resolve()
      .then(() => rpc.call("refreshBoard", {}))
      .then((result) => {
        if (result.ok) {
          setProblem(null);
          refresh();
        } else {
          setProblem(`Could not rebuild the board: ${result.reason}`);
        }
      })
      .catch((cause: unknown) => {
        setProblem(`Could not rebuild the board: ${cause instanceof Error ? cause.message : String(cause)}`);
      })
      .finally(() => {
        busy.current = false;
        setRunning(false);
      });
  }, [refresh, rpc]);
  return { force, running, problem };
}

/** Header: mute or unmute the new-decision chime (persisted). */
function SoundToggle() {
  const sound = useSound();
  const label = sound.muted ? "Unmute the new-decision sound" : "Mute the new-decision sound";
  return (
    <IconButton label={label} pressed={sound.muted} onClick={() => sound.store.toggleMuted()}>
      <Glyph name={sound.muted ? "bell-off" : "bell"} className="size-4" />
    </IconButton>
  );
}

/** Browsers start audio only after a user gesture; say so until one arms the chime. */
function SoundHint() {
  const sound = useSound();
  if (sound.muted || sound.armed || !sound.supported) return null;
  return (
    <p className="lb-sound-hint" data-testid="sound-hint">
      <Glyph name="bell" />
      Tap anywhere on the board to turn on the sound for new decisions.
    </p>
  );
}

function StaleBanner({ board, minutes }: { board: Board; minutes: number | null }) {
  const text =
    board.schema === 1
      ? minutes === null
        ? "The board has no valid update time, so it may be out of date."
        : `The board is ${minutes} min old, so it may be out of date.`
      : minutes === null
        ? "The board has no valid check time, so it may be out of date."
        : `The feed last checked the board ${minutes} min ago, so it may be out of date.`;
  return (
    <div className="lb-banner" role="status" data-testid="stale-banner">
      {text} Check the lead thread before you act on it.
    </div>
  );
}

/**
 * Full-height scrolling frame for the nav-panel page. A project view is
 * `?project=<id>`, or the `project/<id>` sub-path the page navigates to.
 */
export function LeadBoardPage({ subPath = "" }: Partial<PluginNavPanelProps>) {
  const navigate = useBbNavigate();
  const project = projectFromLocation(subPath, typeof window === "undefined" ? "" : window.location.search);
  const view: ViewControl = {
    project,
    setProject: (id) => navigate.toPluginPanel("board", { subPath: id === null ? "" : `project/${encodeURIComponent(id)}` }),
    loops: loopsFromLocation(subPath),
    setLoops: (screen) =>
      navigate.toPluginPanel("board", { subPath: screen === null ? "" : screen === "loops" ? "loops" : "loops/review" }),
  };
  return (
    <div className="lb-page">
      <LeadBoard view={view} />
    </div>
  );
}
