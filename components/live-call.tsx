import { useCallback, useEffect, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { ParticipantKind, Room, RoomEvent, Track, type RemoteParticipant, type RemoteTrack } from "livekit-client";
import type { serverContract } from "@/lib/voice-contract";
import { DEFAULT_GEMINI_VOICE, GEMINI_VOICES, VOICE_QUALITY } from "@/lib/gemini-voices";
import { Button } from "@/components/ui/button";
import "./live-call.css";

const TOPIC = "factory.gemini.v1";
const AGENT = "factory-gemini";
const SESSION_MS = 15 * 60 * 1000;
const READY_MS = 30 * 1000;
const NAV_TARGETS = ["activity", "overview", "close", "next", "previous"] as const;
type Target = (typeof NAV_TARGETS)[number];
type CallState = "idle" | "consent" | "connecting" | "waiting" | "live" | "error";
const VOICE_STORAGE_KEY = "lead-board.gemini-voice";
type GeminiVoice = (typeof GEMINI_VOICES)[number];

function savedVoice(): GeminiVoice {
  try {
    const value = window.localStorage.getItem(VOICE_STORAGE_KEY);
    return GEMINI_VOICES.find((voice) => voice === value) ?? DEFAULT_GEMINI_VOICE;
  } catch { return DEFAULT_GEMINI_VOICE; }
}

export type LiveCallProps = {
  onDraft(text: string): void;
  onNavigate(target: Target): void;
  onActiveChange?(active: boolean): void;
};

function verifiedAgent(participant: RemoteParticipant | undefined): participant is RemoteParticipant {
  return participant?.identity === AGENT && participant.kind === ParticipantKind.AGENT;
}

export function parseCallMessage(payload: Uint8Array):
  | { type: "ready" }
  | { type: "draft"; text: string }
  | { type: "action"; text: string }
  | { type: "navigate"; target: Target }
  | { type: "error" }
  | null {
  if (payload.byteLength > 8192) return null;
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(payload));
    if (!value || typeof value !== "object" || !("type" in value)) return null;
    if (value.type === "ready") return { type: "ready" };
    if (value.type === "draft" && "text" in value && typeof value.text === "string") {
      const text = value.text.trim();
      return text.length > 0 && text.length <= 2000 ? { type: "draft", text } : null;
    }
    if (value.type === "action" && "text" in value && typeof value.text === "string") {
      const text = value.text.trim();
      return text.length > 0 && text.length <= 300 ? { type: "action", text } : null;
    }
    if (value.type === "navigate" && "target" in value && NAV_TARGETS.includes(value.target as Target)) {
      return { type: "navigate", target: value.target as Target };
    }
    if (value.type === "error") return { type: "error" };
  } catch { /* Ignore malformed packets. */ }
  return null;
}

/** A self-contained call control. Its parent decides where to place it beside the composer. */
export function LiveCall({ onDraft, onNavigate, onActiveChange }: LiveCallProps) {
  const rpc = useRpc<typeof serverContract>();
  const [state, setState] = useState<CallState>("idle");
  const [error, setError] = useState("");
  const [muted, setMuted] = useState(false);
  const [remaining, setRemaining] = useState(SESSION_MS);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [agentSpeaking, setAgentSpeaking] = useState(false);
  const [voice, setVoice] = useState<GeminiVoice>(savedVoice);
  const [boardContext, setBoardContext] = useState(true);
  const [actions, setActions] = useState(false);
  const [actionStatus, setActionStatus] = useState("");
  const roomRef = useRef<Room | null>(null);
  const runRef = useRef(0);
  const deadlineRef = useRef(0);
  const readyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const readyRef = useRef(false);
  const callbacks = useRef({ onDraft, onNavigate, onActiveChange });
  callbacks.current = { onDraft, onNavigate, onActiveChange };

  const stop = useCallback((next: CallState = "idle", message = "") => {
    runRef.current += 1;
    if (readyTimerRef.current) clearTimeout(readyTimerRef.current);
    if (intervalRef.current) clearInterval(intervalRef.current);
    readyTimerRef.current = null;
    intervalRef.current = null;
    const room = roomRef.current;
    roomRef.current = null;
    readyRef.current = false;
    // disconnect stops local capture and removes the room's event subscriptions.
    if (room) void room.disconnect();
    audioRef.current?.pause();
    if (audioRef.current) audioRef.current.srcObject = null;
    callbacks.current.onActiveChange?.(false);
    setMuted(false);
    setAudioBlocked(false);
    setAgentSpeaking(false);
    setActions(false);
    setActionStatus("");
    setError(message);
    setState(next);
  }, []);

  useEffect(() => {
    const close = () => stop();
    window.addEventListener("pagehide", close);
    return () => {
      window.removeEventListener("pagehide", close);
      stop();
    };
  }, [stop]);

  const start = async () => {
    if (state !== "consent") return;
    const run = ++runRef.current;
    readyRef.current = false;
    deadlineRef.current = Date.now() + SESSION_MS;
    setRemaining(SESSION_MS);
    setError("");
    setState("connecting");
    callbacks.current.onActiveChange?.(true);
    intervalRef.current = setInterval(() => {
      const left = Math.max(0, deadlineRef.current - Date.now());
      setRemaining(left);
      if (left === 0) stop("idle");
    }, 1000);
    try {
      const result = await rpc.call("startGeminiCall", { voice, boardContext, ...(actions ? { actions: true as const } : {}) });
      if (run !== runRef.current) return;
      if (!result.ok) throw new Error(result.reason);
      const room = new Room({ adaptiveStream: true, dynacast: true });
      roomRef.current = room;
      const attach = (track: RemoteTrack, participant: RemoteParticipant) => {
        if (run !== runRef.current || room.name !== result.room || !verifiedAgent(participant) || track.kind !== Track.Kind.Audio) return;
        const audio = audioRef.current;
        if (!audio) return;
        track.attach(audio);
        void room.startAudio().then(() => {
          if (run === runRef.current) setAudioBlocked(false);
        }).catch(() => {
          if (run === runRef.current) setAudioBlocked(true);
        });
      };
      room.on(RoomEvent.TrackSubscribed, (track, _publication, participant) => attach(track, participant));
      room.on(RoomEvent.TrackUnsubscribed, (track) => track.detach());
      room.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
        if (run === runRef.current) setAgentSpeaking(speakers.some((speaker) => verifiedAgent(speaker as RemoteParticipant)));
      });
      room.on(RoomEvent.ParticipantDisconnected, (participant) => {
        if (verifiedAgent(participant) && run === runRef.current) stop("error", "The agent disconnected.");
      });
      room.on(RoomEvent.Disconnected, () => {
        if (run === runRef.current) stop("error", "The call disconnected.");
      });
      room.on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
        if (run !== runRef.current || topic !== TOPIC || !verifiedAgent(participant)) return;
        const message = parseCallMessage(payload);
        if (!message) return;
        if (message.type === "ready" && roomRef.current === room && !readyRef.current && room.name === result.room && room.localParticipant.identity === "factory-desktop") {
          readyRef.current = true;
          if (readyTimerRef.current) clearTimeout(readyTimerRef.current);
          readyTimerRef.current = null;
          setState("live");
          // The microphone is requested only after verified agent readiness.
          void room.localParticipant.setMicrophoneEnabled(true).then(() => {
            if (run !== runRef.current || roomRef.current !== room) void room.localParticipant.setMicrophoneEnabled(false).catch(() => {});
          }).catch(() => {
            if (run === runRef.current) stop("error", "Microphone access was denied or unavailable.");
          });
        } else if (message.type === "error") {
          stop("error", "The agent reported an error. Try again.");
        } else if (!readyRef.current) {
          return;
        } else if (message.type === "draft") {
          callbacks.current.onDraft(message.text);
        } else if (message.type === "action" && actions) {
          setActionStatus(message.text);
        } else if (message.type === "navigate") {
          callbacks.current.onNavigate(message.target);
        }
      });
      await room.connect(result.url, result.token, { autoSubscribe: true });
      if (run !== runRef.current) { void room.disconnect(); return; }
      if (room.localParticipant.identity !== "factory-desktop") throw new Error("Call identity verification failed.");
      if (room.name !== result.room) throw new Error("Call room verification failed.");
      if (!readyRef.current) {
        setState("waiting");
        readyTimerRef.current = setTimeout(() => {
          if (run === runRef.current) stop("error", "The agent did not become ready. Try again.");
        }, READY_MS);
      }
      for (const participant of room.remoteParticipants.values()) {
        if (!verifiedAgent(participant)) continue;
        for (const publication of participant.audioTrackPublications.values()) {
          if (publication.track) attach(publication.track, participant);
        }
      }
    } catch {
      if (run === runRef.current) stop("error", "Could not start the call. Check microphone access and try again.");
    }
  };

  const toggleMute = async () => {
    const room = roomRef.current;
    if (!room || state !== "live") return;
    const run = runRef.current;
    const nextMuted = !muted;
    try {
      await room.localParticipant.setMicrophoneEnabled(!nextMuted);
      if (run !== runRef.current || roomRef.current !== room) {
        void room.localParticipant.setMicrophoneEnabled(false).catch(() => {});
        return;
      }
      setMuted(nextMuted);
    } catch { if (run === runRef.current) stop("error", "Could not change microphone state."); }
  };

  const resumeAudio = () => {
    const room = roomRef.current;
    if (!room) return;
    const run = runRef.current;
    void room.startAudio().then(() => {
      if (run === runRef.current && roomRef.current === room) setAudioBlocked(false);
    }).catch(() => {
      if (run === runRef.current && roomRef.current === room) setAudioBlocked(true);
    });
  };

  const active = state === "connecting" || state === "waiting" || state === "live";
  const chooseVoice = (value: string) => {
    const selected = GEMINI_VOICES.find((candidate) => candidate === value);
    if (!selected) return;
    setVoice(selected);
    try { window.localStorage.setItem(VOICE_STORAGE_KEY, selected); } catch { /* Storage may be unavailable. */ }
  };
  const minutes = Math.floor(remaining / 60000);
  const seconds = Math.ceil((remaining % 60000) / 1000);
  return (
    <div className="lb-live-call" data-active={active} aria-label="Live call">
      {state === "idle" || state === "error" ? (
        <Button type="button" size="sm" variant="outline" onClick={() => { setActions(false); setActionStatus(""); setState("consent"); }} aria-label="Call the lead">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" width="16" height="16"><path d="M21 16.5v3a2 2 0 0 1-2.2 2A18 18 0 0 1 2.5 5.2 2 2 0 0 1 4.5 3h3a2 2 0 0 1 2 1.7l.5 2.8a2 2 0 0 1-.6 1.8L7.6 11a14 14 0 0 0 5.4 5.4l1.7-1.8a2 2 0 0 1 1.8-.6l2.8.5a2 2 0 0 1 1.7 2Z" /></svg>
          Call
        </Button>
      ) : null}
      {state === "consent" ? (
        <div className="lb-live-consent" role="dialog" aria-label="Start a live call">
          <strong>Call the lead</strong>
          <p>Your microphone audio goes through LiveKit to Google Gemini 4 Live. The call uses speech transcription. Gemini receives board item counts during the call. It can navigate the board and suggest drafts. Calls may incur charges and end after 15 minutes.</p>
          <label className="lb-live-field">Voice
            <select aria-label="Voice" value={voice} onChange={(event) => chooseVoice(event.target.value)}>
              {GEMINI_VOICES.map((option) => <option key={option} value={option}>{option} · {VOICE_QUALITY[option]}</option>)}
            </select>
          </label>
          <label className="lb-live-context"><input type="checkbox" checked={boardContext} onChange={(event) => setBoardContext(event.target.checked)} /> Let Gemini read decision titles, project progress, and recent activity through LiveKit during this call.</label>
          <label className="lb-live-context lb-live-action-consent"><input type="checkbox" checked={actions} onChange={(event) => setActions(event.target.checked)} />
            <span><strong>Allow voice actions for this call</strong><span> Gemini can ask the Steward to assign tasks, switch an agent’s model or set a preferred model for future workers. Each action requires a spoken readback and a separate “confirm” plus 3 digits. Actions may start billable work. Voice actions cannot approve, merge, or deploy.</span></span>
          </label>
          <div className="lb-live-actions"><Button type="button" size="sm" onClick={() => void start()}>Start call</Button><Button type="button" size="sm" variant="ghost" onClick={() => { setActions(false); setState("idle"); }}>Cancel</Button></div>
        </div>
      ) : null}
      {active ? (
        <div className="lb-live-bar" role="status">
          <span className="lb-live-dot" aria-hidden="true" />
          <span>{state === "connecting" ? "Connecting…" : state === "waiting" ? "Waiting for agent…" : muted ? "Call · muted" : agentSpeaking ? "Call · agent speaking" : "Call · listening"}</span>
          <span className="lb-live-time">{minutes}:{String(seconds).padStart(2, "0")}</span>
          {state === "live" ? <Button type="button" size="sm" variant="ghost" onClick={() => void toggleMute()}>{muted ? "Unmute" : "Mute"}</Button> : null}
          <Button type="button" size="sm" variant="outline" onClick={() => stop()}>End call</Button>
        </div>
      ) : null}
      {audioBlocked && active ? <Button type="button" size="sm" variant="outline" onClick={resumeAudio}>Play call audio</Button> : null}
      {state === "live" && actions && actionStatus ? <p className="lb-live-action-status" role="status" aria-live="polite"><strong>Voice action</strong><span>{actionStatus}</span></p> : null}
      {state === "error" ? <p className="lb-live-error" role="alert">{error}</p> : null}
      <audio ref={audioRef} autoPlay playsInline />
    </div>
  );
}
