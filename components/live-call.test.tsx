// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveCall, parseCallMessage } from "./live-call";

const mock = vi.hoisted(() => ({
  rooms: [] as Array<{
    name: string;
    handlers: Record<string, (...args: any[]) => void>;
    localParticipant: { identity: string; setMicrophoneEnabled: ReturnType<typeof vi.fn> };
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    startAudio: ReturnType<typeof vi.fn>;
  }>,
  call: vi.fn(),
}));

vi.mock("@get-bb/plugin-sdk/app", () => ({ useRpc: () => ({ call: mock.call }) }));
vi.mock("livekit-client", () => ({
  ParticipantKind: { AGENT: 4 },
  Track: { Kind: { Audio: "audio" } },
  RoomEvent: {
    TrackSubscribed: "trackSubscribed", TrackUnsubscribed: "trackUnsubscribed",
    ParticipantDisconnected: "participantDisconnected", Disconnected: "disconnected",
    DataReceived: "dataReceived", ActiveSpeakersChanged: "activeSpeakersChanged",
  },
  Room: class {
    name = "";
    handlers: Record<string, (...args: any[]) => void> = {};
    localParticipant = { identity: "factory-desktop", setMicrophoneEnabled: vi.fn().mockResolvedValue(undefined) };
    connect = vi.fn(async () => { this.name = "factory-gemini-test"; });
    disconnect = vi.fn().mockResolvedValue(undefined);
    startAudio = vi.fn().mockResolvedValue(undefined);
    remoteParticipants = new Map();
    constructor() { mock.rooms.push(this); }
    on(name: string, handler: (...args: any[]) => void) { this.handlers[name] = handler; return this; }
  },
}));

const packet = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const agent = { identity: "factory-gemini", kind: 4 };
const unknown = { identity: "factory-gemini", kind: 0 };

async function start() {
  fireEvent.click(screen.getByRole("button", { name: "Call the lead" }));
  fireEvent.click(screen.getByRole("button", { name: "Start call" }));
  await waitFor(() => expect(mock.rooms).toHaveLength(1));
  await screen.findByText("Waiting for agent…");
  return mock.rooms[0]!;
}

beforeEach(() => {
  window.localStorage.clear();
  mock.rooms.length = 0;
  mock.call.mockReset().mockResolvedValue({ ok: true, url: "wss://example.test", token: "ephemeral", room: "factory-gemini-test" });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("LiveCall", () => {
  it("shows the data choice, remembers the selected voice, and sends both consent choices", async () => {
    const view = render(<LiveCall onDraft={vi.fn()} onNavigate={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Call the lead" }));
    expect(screen.getByText(/decision titles, project progress, and recent activity/)).toBeTruthy();
    expect((screen.getByRole("combobox", { name: "Voice" }) as HTMLSelectElement).value).toBe("Sulafat");
    fireEvent.change(screen.getByRole("combobox", { name: "Voice" }), { target: { value: "Achernar" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /Let Gemini read decision titles/ }));
    expect((screen.getByRole("checkbox", { name: /Allow voice actions for this call/ }) as HTMLInputElement).checked).toBe(false);
    expect(mock.call).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Start call" }));
    await waitFor(() => expect(mock.call).toHaveBeenCalledWith("startGeminiCall", { voice: "Achernar", boardContext: false }));
    view.unmount();
    render(<LiveCall onDraft={vi.fn()} onNavigate={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Call the lead" }));
    expect((screen.getByRole("combobox", { name: "Voice" }) as HTMLSelectElement).value).toBe("Achernar");
    fireEvent.click(screen.getByRole("button", { name: "Start call" }));
    await waitFor(() => expect(mock.call).toHaveBeenLastCalledWith("startGeminiCall", { voice: "Achernar", boardContext: true }));
  });
  it("opts into actions for only one call, independently of board context", async () => {
    render(<LiveCall onDraft={vi.fn()} onNavigate={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Call the lead" }));
    expect(screen.getByText(/speech transcription/)).toBeTruthy();
    expect(screen.getByText(/ask the Steward to assign tasks/)).toBeTruthy();
    expect(screen.getByText(/spoken readback and a separate “confirm” plus 3 digits/)).toBeTruthy();
    expect(screen.getByText(/cannot approve, merge, or deploy/)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /Let Gemini read decision titles/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Allow voice actions for this call/ }));
    fireEvent.click(screen.getByRole("button", { name: "Start call" }));
    await waitFor(() => expect(mock.call).toHaveBeenCalledWith("startGeminiCall", { voice: "Sulafat", boardContext: false, actions: true }));
    fireEvent.click(screen.getByRole("button", { name: "End call" }));
    fireEvent.click(screen.getByRole("button", { name: "Call the lead" }));
    expect((screen.getByRole("checkbox", { name: /Allow voice actions for this call/ }) as HTMLInputElement).checked).toBe(false);
  });

  it("shows only verified ready action status with opt-in and clears it on end", async () => {
    render(<LiveCall onDraft={vi.fn()} onNavigate={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Call the lead" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Allow voice actions for this call/ }));
    fireEvent.click(screen.getByRole("button", { name: "Start call" }));
    await screen.findByText("Waiting for agent…");
    const room = mock.rooms[0]!;
    const action = packet({ type: "action", text: "Prepared task assignment" });
    act(() => room.handlers.dataReceived(action, agent, 0, "factory.gemini.v1"));
    expect(screen.queryByText("Prepared task assignment")).toBeNull();
    act(() => room.handlers.dataReceived(packet({ type: "ready" }), agent, 0, "factory.gemini.v1"));
    act(() => room.handlers.dataReceived(action, unknown, 0, "factory.gemini.v1"));
    act(() => room.handlers.dataReceived(action, agent, 0, "other.topic"));
    expect(screen.queryByText("Prepared task assignment")).toBeNull();
    act(() => room.handlers.dataReceived(action, agent, 0, "factory.gemini.v1"));
    expect(screen.getByText("Prepared task assignment").closest('[role="status"]')?.textContent).toContain("Voice action");
    fireEvent.click(screen.getByRole("button", { name: "End call" }));
    expect(screen.queryByText("Prepared task assignment")).toBeNull();
    act(() => room.handlers.dataReceived(action, agent, 0, "factory.gemini.v1"));
    expect(screen.queryByText("Prepared task assignment")).toBeNull();
  });

  it("ignores action packets without opt-in and rejects malformed action text", async () => {
    expect(parseCallMessage(packet({ type: "action", text: " " }))).toBeNull();
    expect(parseCallMessage(packet({ type: "action", text: "x".repeat(301) }))).toBeNull();
    expect(parseCallMessage(packet({ type: "action", text: 123 }))).toBeNull();
    expect(parseCallMessage(packet({ type: "action", text: " Ready " }))).toEqual({ type: "action", text: "Ready" });
    render(<LiveCall onDraft={vi.fn()} onNavigate={vi.fn()} />);
    const room = await start();
    act(() => room.handlers.dataReceived(packet({ type: "ready" }), agent, 0, "factory.gemini.v1"));
    act(() => room.handlers.dataReceived(packet({ type: "action", text: "Should not appear" }), agent, 0, "factory.gemini.v1"));
    expect(screen.queryByText("Should not appear")).toBeNull();
  });
  it("requires consent and verified readiness before microphone capture", async () => {
    const onActiveChange = vi.fn();
    render(<LiveCall onDraft={vi.fn()} onNavigate={vi.fn()} onActiveChange={onActiveChange} />);
    expect(mock.call).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Call the lead" }));
    expect(screen.getByText(/Your microphone audio goes through LiveKit to Google Gemini/)).toBeTruthy();
    expect(mock.call).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Start call" }));
    await screen.findByText("Waiting for agent…");
    const room = mock.rooms[0]!;
    expect(onActiveChange).toHaveBeenCalledWith(true);
    expect(room.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
    act(() => room.handlers.dataReceived(packet({ type: "ready" }), unknown, 0, "factory.gemini.v1"));
    expect(room.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
    act(() => room.handlers.dataReceived(packet({ type: "ready" }), agent, 0, "other.topic"));
    expect(room.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
    act(() => room.handlers.dataReceived(packet({ type: "ready" }), agent, 0, "factory.gemini.v1"));
    expect(room.localParticipant.setMicrophoneEnabled).toHaveBeenCalledWith(true);
    expect(screen.getByText("Call · listening")).toBeTruthy();
  });

  it("ignores unverified audio and data, routes verified suggestions, and mutes then ends", async () => {
    const onDraft = vi.fn();
    const onNavigate = vi.fn();
    const onActiveChange = vi.fn();
    render(<LiveCall onDraft={onDraft} onNavigate={onNavigate} onActiveChange={onActiveChange} />);
    const room = await start();
    const track = { kind: "audio", attach: vi.fn(), detach: vi.fn() };
    act(() => room.handlers.trackSubscribed(track, {}, unknown));
    expect(track.attach).not.toHaveBeenCalled();
    act(() => room.handlers.dataReceived(packet({ type: "draft", text: "too early" }), agent, 0, "factory.gemini.v1"));
    expect(onDraft).not.toHaveBeenCalled();
    act(() => room.handlers.dataReceived(packet({ type: "ready" }), agent, 0, "factory.gemini.v1"));
    act(() => room.handlers.trackSubscribed(track, {}, agent));
    expect(track.attach).toHaveBeenCalledTimes(1);
    act(() => room.handlers.dataReceived(packet({ type: "draft", text: "Review me" }), unknown, 0, "factory.gemini.v1"));
    expect(onDraft).not.toHaveBeenCalled();
    act(() => room.handlers.dataReceived(packet({ type: "draft", text: "Review me" }), agent, 0, "factory.gemini.v1"));
    act(() => room.handlers.dataReceived(packet({ type: "navigate", target: "activity" }), agent, 0, "factory.gemini.v1"));
    expect(onDraft).toHaveBeenCalledWith("Review me");
    expect(onNavigate).toHaveBeenCalledWith("activity");
    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    await screen.findByRole("button", { name: "Unmute" });
    expect(room.localParticipant.setMicrophoneEnabled).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "End call" }));
    expect(room.disconnect).toHaveBeenCalled();
    expect(onActiveChange).toHaveBeenLastCalledWith(false);
    act(() => room.handlers.dataReceived(packet({ type: "draft", text: "stale" }), agent, 0, "factory.gemini.v1"));
    expect(onDraft).toHaveBeenCalledTimes(1);
  });

  it("redacts remote errors and disconnects on pagehide", async () => {
    render(<LiveCall onDraft={vi.fn()} onNavigate={vi.fn()} />);
    const room = await start();
    act(() => room.handlers.dataReceived(packet({ type: "error", reason: "secret-key" }), agent, 0, "factory.gemini.v1"));
    expect(screen.getByRole("alert").textContent).toMatch(/agent reported an error/i);
    expect(screen.getByRole("alert").textContent).not.toContain("secret-key");
    expect(room.disconnect).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Call the lead" }));
    fireEvent.click(screen.getByRole("button", { name: "Start call" }));
    await waitFor(() => expect(mock.rooms).toHaveLength(2));
    act(() => window.dispatchEvent(new Event("pagehide")));
    expect(mock.rooms[1]!.disconnect).toHaveBeenCalled();
  });

  it("rejects a different room before using its audio or ready packet", async () => {
    mock.call.mockResolvedValue({ ok: true, url: "wss://example.test", token: "ephemeral", room: "factory-gemini-other" });
    render(<LiveCall onDraft={vi.fn()} onNavigate={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Call the lead" }));
    fireEvent.click(screen.getByRole("button", { name: "Start call" }));
    await waitFor(() => expect(mock.rooms).toHaveLength(1));
    const room = mock.rooms[0]!;
    const track = { kind: "audio", attach: vi.fn(), detach: vi.fn() };
    act(() => room.handlers.trackSubscribed(track, {}, agent));
    act(() => room.handlers.dataReceived(packet({ type: "ready" }), agent, 0, "factory.gemini.v1"));
    expect(track.attach).not.toHaveBeenCalled();
    expect(room.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
    await waitFor(() => expect(room.disconnect).toHaveBeenCalled());
  });

  it("turns off a microphone enable that resolves after the call ended", async () => {
    render(<LiveCall onDraft={vi.fn()} onNavigate={vi.fn()} />);
    const room = await start();
    let resolveEnable!: () => void;
    room.localParticipant.setMicrophoneEnabled.mockImplementationOnce(() => new Promise<void>((resolve) => { resolveEnable = resolve; }));
    act(() => room.handlers.dataReceived(packet({ type: "ready" }), agent, 0, "factory.gemini.v1"));
    fireEvent.click(screen.getByRole("button", { name: "End call" }));
    await act(async () => resolveEnable());
    expect(room.localParticipant.setMicrophoneEnabled).toHaveBeenLastCalledWith(false);
  });
});
