// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { loadPluginApp, renderSlot, type RenderSlotOptions } from "@get-bb/plugin-sdk/testing/app";
import fixtureV2 from "../fixtures/board-v2.json";
import { resetSentStores } from "./sent-store";

const SETTINGS = { boardHostId: "host_board1", boardPath: "/test/board.json", leadThreadId: "thr_lead1" };
import { fakeFiles } from "../lib/needs-feed-fixture";

const CHECKED = Date.parse(fixtureV2.checkedAt);

type Rpc = NonNullable<RenderSlotOptions["rpc"]>;

async function renderPanel({ voice = false, rpc = {} as Rpc, transcribe = "" as string | Error } = {}) {
  const app = await loadPluginApp(() => import("../app"));
  const host = { content: JSON.stringify(fixtureV2) };
  const read = vi.fn(async () => ({
    path: SETTINGS.boardPath,
    content: host.content,
    contentEncoding: "utf8" as const,
    sha256: createHash("sha256").update(host.content).digest("hex"),
    sizeBytes: host.content.length,
  }));
  const send = vi.fn(async (_args: unknown) => ({ ok: true as const, delivery: "sent" as const }));
  const transcribeVoice = vi.fn(async (_args: { file: Blob }) => {
    if (transcribe instanceof Error) throw transcribe;
    return { text: transcribe };
  });
  const slot = renderSlot(
    app.threadPanelActions[0]!,
    { threadId: "thr_lead1", params: null },
    {
      settings: { ...SETTINGS, voice },
      rpc,
      sdk: {
        files: fakeFiles(read, () => host.content),
        threads: { send },
        system: { transcribeVoice },
      } as unknown as RenderSlotOptions["sdk"],
    },
  );
  await slot.findByRole("article");
  /** A poll that finds a newer event at the top of the feed. */
  const newActivity = async (text: string) => {
    const board = JSON.parse(host.content) as { recent: unknown[]; updatedAt: string };
    board.recent.unshift({ at: "2026-10-20T16:59:00.000Z", project: "factory", kind: "merged", text, link: null });
    board.updatedAt = "2026-10-20T16:59:00.000Z";
    host.content = JSON.stringify(board);
    fireEvent.click(slot.getByRole("button", { name: "Refresh the board" }));
    await slot.findByText(text);
  };
  return { slot, send, transcribeVoice, newActivity };
}

function sentText(call: unknown[]): string {
  return (call[0] as { input: { text: string }[] }).input[0]!.text;
}

const card = (slot: Awaited<ReturnType<typeof renderPanel>>["slot"], title: string) => {
  for (let i = 0; i < 12; i++) {
    const found = slot.queryByRole("article", { name: title });
    if (found) return within(found);
    const next = slot.queryByRole("button", { name: "Next decision" });
    if (!next) break;
    fireEvent.click(next);
  }
  return within(slot.getByRole("article", { name: title }));
};

function openActivity(slot: Awaited<ReturnType<typeof renderPanel>>["slot"]) {
  if (!slot.queryByTestId("drawer-activity")) fireEvent.click(slot.getByTestId("corner-activity"));
  return within(slot.getByTestId("drawer-activity"));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(CHECKED + 3 * 60_000);
  localStorage.clear();
  resetSentStores();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Reply", () => {
  it("sends Nick's text with a reference line, only when he presses Send", async () => {
    const { slot, send } = await renderPanel();
    const release = card(slot, "Release Demo 1.2 to production");
    fireEvent.click(release.getByRole("button", { name: "Reply: Release Demo 1.2 to production" }));
    const box = release.getByRole("textbox", { name: "Reply: Release Demo 1.2 to production" });
    expect(release.getByText("Re: Release Demo 1.2 to production [demo-release]")).toBeTruthy();
    fireEvent.change(box, { target: { value: "Hold until Monday, please." } });
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(release.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(sentText(send.mock.calls[0]!)).toBe("Re: Release Demo 1.2 to production [demo-release]\nHold until Monday, please.");
    await waitFor(() => expect(release.queryByRole("textbox")).toBeNull());
    expect(Object.keys(localStorage).filter((key) => key.includes(":draft:"))).toEqual([]);
  });

  it("keeps an unsent draft per card across closing and reopening the panel", async () => {
    const first = await renderPanel();
    const copy = card(first.slot, "Pick the consent form wording");
    fireEvent.click(copy.getByRole("button", { name: "Reply: Pick the consent form wording" }));
    fireEvent.change(copy.getByRole("textbox"), { target: { value: "Short, but add the clinic name" } });
    cleanup();

    const second = await renderPanel();
    const again = card(second.slot, "Pick the consent form wording");
    fireEvent.click(again.getByRole("button", { name: "Reply: Pick the consent form wording" }));
    expect((again.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Short, but add the clinic name");
    const other = card(second.slot, "Rotate the demo tokens");
    fireEvent.click(other.getByRole("button", { name: "Reply: Rotate the demo tokens" }));
    expect((other.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
    expect(second.send).not.toHaveBeenCalled();
  });

  it("does not send an empty reply", async () => {
    const { slot } = await renderPanel();
    const release = card(slot, "Release Demo 1.2 to production");
    fireEvent.click(release.getByRole("button", { name: "Reply: Release Demo 1.2 to production" }));
    expect((release.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("replies to a recent-activity row", async () => {
    const { slot, send } = await renderPanel();
    const recent = within(openActivity(slot).getByRole("region", { name: "Recent" }));
    fireEvent.click(recent.getByRole("button", { name: "Reply: Payments review is waiting on a test account" }));
    fireEvent.change(recent.getByRole("textbox"), { target: { value: "Use the sandbox account." } });
    fireEvent.click(recent.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(sentText(send.mock.calls[0]!)).toBe(
      "Re: Payments review is waiting on a test account [demo blocked 2026-10-20T15:55:00.000Z]\nUse the sandbox account.",
    );
  });
});

describe("Reply while the feed updates", () => {
  const ROW = "Reply: Payments review is waiting on a test account";

  it("keeps an open recent-row reply, and its text, when new activity arrives", async () => {
    const { slot, newActivity } = await renderPanel();
    const recent = within(openActivity(slot).getByRole("region", { name: "Recent" }));
    fireEvent.click(recent.getByRole("button", { name: ROW }));
    const box = recent.getByRole("textbox", { name: ROW });
    fireEvent.change(box, { target: { value: "Use the sandbox account." } });
    await newActivity("A newer merge");
    const after = recent.getByRole("textbox", { name: ROW }) as HTMLTextAreaElement;
    expect(after).toBe(box);
    expect(after.value).toBe("Use the sandbox account.");
  });

  it("keeps recording a recent-row reply when new activity arrives mid-dictation", async () => {
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] };
    class FakeRecorder {
      state = "inactive";
      mimeType = "audio/webm";
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      constructor(readonly stream: unknown) {}
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob(["voice"]) });
        this.onstop?.();
      }
    }
    vi.stubGlobal("MediaRecorder", FakeRecorder);
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn(async () => stream) } });
    const { slot, newActivity, transcribeVoice } = await renderPanel({ voice: true, transcribe: "use the sandbox account" });
    const recent = within(openActivity(slot).getByRole("region", { name: "Recent" }));
    fireEvent.click(recent.getByRole("button", { name: ROW }));
    await act(async () => {
      fireEvent.pointerDown(recent.getByRole("button", { name: "Hold to talk into this reply" }));
    });
    await recent.findByRole("button", { name: /Recording/ });
    await newActivity("A newer merge");
    fireEvent.pointerUp(recent.getByRole("button", { name: /Recording/ }));
    await waitFor(() => expect(transcribeVoice).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect((recent.getByRole("textbox", { name: ROW }) as HTMLTextAreaElement).value).toBe("use the sandbox account"),
    );
    Reflect.deleteProperty(navigator, "mediaDevices");
  });
});

describe("per-card voice", () => {
  it("shows no voice icons when the voice setting is off", async () => {
    const { slot } = await renderPanel();
    expect(slot.queryByRole("button", { name: "Read this card aloud" })).toBeNull();
    expect(slot.queryByRole("button", { name: /^Hold to talk/ })).toBeNull();
  });

  it("reads a card in bb-voice's voice when the board host has it", async () => {
    const played: string[] = [];
    class FakeAudio {
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(readonly src: string) {}
      async play() {
        played.push(this.src);
        setTimeout(() => this.onended?.(), 0);
      }
      pause() {}
    }
    vi.stubGlobal("Audio", FakeAudio);
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:clip", revokeObjectURL: () => {} }));
    const speak = vi.fn(async (_input: { text: string }) => ({ ok: true as const, mimeType: "audio/mpeg" as const, audio: "AQID" }));
    const { slot } = await renderPanel({
      voice: true,
      rpc: { voiceStatus: async () => ({ available: true, reason: null }), speak } as unknown as Rpc,
    });
    const release = card(slot, "Release Demo 1.2 to production");
    const speaker = await release.findByRole("button", { name: "Read this card aloud" });
    expect(speaker.parentElement?.getAttribute("title")).toBe("Read this card aloud");
    fireEvent.click(speaker);
    await waitFor(() => expect(played).toEqual(["blob:clip"]));
    expect(speak.mock.calls[0]![0]).toEqual({
      text:
        "Release Demo 1.2 to production. Staging accepted. The lead reads the release back before it runs. " +
        "Options: Hold, or Release. Recommended: Release, because staging acceptance is green.",
    });
  });

  it("falls back to the best browser voice, with a picker, when bb-voice's voice is unavailable", async () => {
    const spoken: { text: string; voice: unknown }[] = [];
    const voices = [
      { name: "Fred", lang: "en-US", localService: true, voiceURI: "fred" },
      { name: "Ava (Premium)", lang: "en-US", localService: true, voiceURI: "ava" },
    ];
    vi.stubGlobal("speechSynthesis", {
      getVoices: () => voices,
      addEventListener: () => {},
      removeEventListener: () => {},
      cancel: () => {},
      speak: (utterance: { text: string; voice: unknown }) => spoken.push(utterance),
    });
    vi.stubGlobal(
      "SpeechSynthesisUtterance",
      class {
        voice: unknown = null;
        lang = "";
        onend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor(readonly text: string) {}
      },
    );
    const { slot } = await renderPanel({
      voice: true,
      rpc: { voiceStatus: async () => ({ available: false, reason: "no key" }) } as unknown as Rpc,
    });
    const picker = (await slot.findByRole("combobox", { name: "Reading voice" })) as HTMLSelectElement;
    expect(picker.value).toBe("ava");
    fireEvent.click(card(slot, "Pick the consent form wording").getByRole("button", { name: "Read this card aloud" }));
    expect(spoken).toHaveLength(1);
    expect(spoken[0]!.text).toContain("Pick the consent form wording.");
    expect(spoken[0]!.voice).toBe(voices[1]);
    fireEvent.change(picker, { target: { value: "fred" } });
    expect(localStorage.getItem("lead-board:voice") ?? Object.entries(localStorage).find(([k]) => k.endsWith(":voice"))?.[1]).toBe("fred");
  });

  it("never sends the lead composer's unfinished draft when its microphone is activated (TYP-9146)", async () => {
    vi.stubGlobal("MediaRecorder", class {});
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn() } });
    const { slot, send } = await renderPanel({ voice: true });
    const composer = within(slot.getByTestId("lead-composer"));
    fireEvent.change(composer.getByRole("textbox", { name: "Message the lead" }), {
      target: { value: "unfinished draft" },
    });
    fireEvent.click(composer.getByRole("button", { name: "Hold to dictate a message to the lead" }));
    await act(async () => {});
    expect(send).not.toHaveBeenCalled();
    expect((composer.getByRole("textbox", { name: "Message the lead" }) as HTMLInputElement).value).toBe(
      "unfinished draft",
    );
    Reflect.deleteProperty(navigator, "mediaDevices");
  });

  describe("lead composer dictation", () => {
    class FakeRecorder {
      state = "inactive";
      mimeType = "audio/webm";
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      constructor(readonly stream: unknown) {}
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob(["voice"]) });
        this.onstop?.();
      }
    }

    beforeEach(() => {
      vi.stubGlobal("MediaRecorder", FakeRecorder);
      const stream = { getTracks: () => [{ stop: vi.fn() }] };
      Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn(async () => stream) } });
    });
    afterEach(() => {
      Reflect.deleteProperty(navigator, "mediaDevices");
    });

    async function dictate(composer: ReturnType<typeof within>) {
      await act(async () => {
        fireEvent.pointerDown(composer.getByRole("button", { name: "Hold to dictate a message to the lead" }));
      });
      fireEvent.pointerUp(await composer.findByRole("button", { name: /Recording/ }));
      await composer.findByRole("button", { name: "Hold to dictate a message to the lead" });
    }

    it("shows exactly what it sends after typed then dictated text (TYP-9483)", async () => {
      const { slot, send } = await renderPanel({ voice: true, transcribe: "check staging" });
      const composer = within(slot.getByTestId("lead-composer"));
      const input = composer.getByRole("textbox", { name: "Message the lead" }) as HTMLInputElement;
      fireEvent.change(input, { target: { value: "Please" } });
      await dictate(composer);
      await waitFor(() => expect(input.value).toContain("check staging"));
      const shown = input.value;
      fireEvent.submit(slot.getByTestId("lead-composer"));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(sentText(send.mock.calls[0]!)).toBe(shown);
      expect(shown).toBe("Please check staging");
    });

    it("keeps a newer dictated draft when an earlier send completes (TYP-9379)", async () => {
      const { slot, send } = await renderPanel({ voice: true, transcribe: "and the follow-up" });
      let finish = () => {};
      send.mockImplementationOnce(
        () => new Promise((resolve) => (finish = () => resolve({ ok: true as const, delivery: "sent" as const }))),
      );
      const composer = within(slot.getByTestId("lead-composer"));
      const input = composer.getByRole("textbox", { name: "Message the lead" }) as HTMLInputElement;
      fireEvent.change(input, { target: { value: "First note" } });
      fireEvent.submit(slot.getByTestId("lead-composer"));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      await dictate(composer);
      await waitFor(() => expect(input.value).toContain("and the follow-up"));
      await act(async () => finish());
      await waitFor(() => expect(input.disabled).toBe(false));
      expect(sentText(send.mock.calls[0]!)).toBe("First note");
      expect(input.value).toBe("and the follow-up");
    });
  });

  it("keeps the header's Read aloud and Hold to talk as icons with tooltips", async () => {
    vi.stubGlobal("MediaRecorder", class {});
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn() } });
    const { slot } = await renderPanel({
      voice: true,
      rpc: { voiceStatus: async () => ({ available: true, reason: null }) } as unknown as Rpc,
    });
    const voice = within(slot.getByRole("region", { name: "Voice" }));
    const read = await voice.findByRole("button", { name: "Read aloud" });
    const talk = voice.getByRole("button", { name: "Hold to talk" });
    expect(read.parentElement?.getAttribute("title")).toBe("Read aloud");
    expect(talk.parentElement?.getAttribute("title")).toBe("Hold to talk");
    expect(read.textContent).toBe("");
    Reflect.deleteProperty(navigator, "mediaDevices");
  });

  it("fills the card's reply with what Nick said, prefixed by the card reference, and waits for Send", async () => {
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] };
    class FakeRecorder {
      state = "inactive";
      mimeType = "audio/webm";
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      constructor(readonly stream: unknown) {}
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob(["voice"]) });
        this.onstop?.();
      }
    }
    vi.stubGlobal("MediaRecorder", FakeRecorder);
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn(async () => stream) } });
    const { slot, send } = await renderPanel({ voice: true, transcribe: " go with the short one " });
    const copy = card(slot, "Pick the consent form wording");
    const mic = copy.getByRole("button", { name: "Hold to talk about: Pick the consent form wording" });
    await act(async () => {
      fireEvent.pointerDown(mic);
    });
    fireEvent.pointerUp(await copy.findByRole("button", { name: /Recording/ }));
    const box = (await copy.findByRole("textbox", { name: "Reply: Pick the consent form wording" })) as HTMLTextAreaElement;
    expect(box.value).toBe("go with the short one");
    expect(copy.getByText("Re: Pick the consent form wording [demo-copy]")).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
    Reflect.deleteProperty(navigator, "mediaDevices");
  });
});

// Local Web Speech doubles: no browser audio, microphone or network is used.
describe("browser speech playback", () => {
  class Utterance {
    voice: unknown = null;
    lang = "";
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(readonly text: string) {}
  }
  let spoken: Utterance[];
  const synth = {
    getVoices: () => [],
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    cancel: vi.fn(),
    speak: vi.fn((utterance: Utterance) => spoken.push(utterance)),
  };

  beforeEach(() => {
    spoken = [];
    vi.clearAllMocks();
    vi.stubGlobal("speechSynthesis", synth);
    vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
  });

  it.each(["onend", "onerror"] as const)("clears playback on %s and ignores a replaced reading's late event", async (event) => {
    const { slot, send } = await renderPanel({
      voice: true,
      rpc: { voiceStatus: async () => ({ available: false, reason: "offline" }) } as unknown as Rpc,
    });
    const copy = card(slot, "Pick the consent form wording");
    fireEvent.click(await copy.findByRole("button", { name: "Read this card aloud" }));
    expect(spoken[0]!.text).toContain("Pick the consent form wording.");
    expect(copy.getByRole("button", { name: "Stop reading this card" })).toBeTruthy();

    const release = card(slot, "Release Demo 1.2 to production");
    fireEvent.click(release.getByRole("button", { name: "Read this card aloud" }));
    expect(synth.cancel).toHaveBeenCalledTimes(2);
    act(() => spoken[0]![event]?.());
    expect(release.queryByRole("button", { name: "Stop reading this card" })).not.toBeNull();
    act(() => spoken[1]![event]?.());
    expect(release.getByRole("button", { name: "Read this card aloud" })).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
  });

  it("stops on a second click and cancels speech and removes its voice listener on close", async () => {
    const { slot } = await renderPanel({
      voice: true,
      rpc: { voiceStatus: async () => ({ available: false, reason: "offline" }) } as unknown as Rpc,
    });
    const copy = card(slot, "Pick the consent form wording");
    fireEvent.click(await copy.findByRole("button", { name: "Read this card aloud" }));
    fireEvent.click(copy.getByRole("button", { name: "Stop reading this card" }));
    expect(spoken).toHaveLength(1);
    expect(synth.cancel).toHaveBeenCalledTimes(2);
    fireEvent.click(copy.getByRole("button", { name: "Read this card aloud" }));
    slot.lifecycle.unmount();
    expect(synth.cancel).toHaveBeenCalledTimes(4);
    expect(synth.removeEventListener).toHaveBeenCalledWith("voiceschanged", synth.addEventListener.mock.calls[0]![1]);
  });

  it.each(["unavailable", "rejected"] as const)("falls back to browser playback when speak is %s", async (failure) => {
    const speak = vi.fn(async (_input: { text: string }) => {
      if (failure === "rejected") throw new Error("offline synthesis");
      return { ok: false, reason: "offline synthesis" };
    });
    const { slot } = await renderPanel({
      voice: true,
      rpc: { voiceStatus: async () => ({ available: true, reason: null }), speak } as unknown as Rpc,
    });
    const copy = card(slot, "Pick the consent form wording");
    fireEvent.click(await copy.findByRole("button", { name: "Read this card aloud" }));
    await waitFor(() => expect(spoken).toHaveLength(1));
    expect(spoken[0]!.text).toBe(speak.mock.calls[0]![0].text);
    act(() => spoken[0]!.onend?.());
    fireEvent.click(copy.getByRole("button", { name: "Read this card aloud" }));
    expect(spoken).toHaveLength(2);
    expect(speak).toHaveBeenCalledTimes(1);
  });
});

describe("browser speech recognition", () => {
  class Recognition {
    lang = "";
    interimResults = true;
    continuous = false;
    onresult: ((event: { results: { transcript: string }[][] }) => void) | null = null;
    onerror: ((event: { error: string }) => void) | null = null;
    onend: (() => void) | null = null;
    start = vi.fn();
    stop = vi.fn();
    abort = vi.fn();
    constructor() { recognitions.push(this); }
  }
  let recognitions: Recognition[];
  let mediaDevices: PropertyDescriptor | undefined;

  beforeEach(() => {
    recognitions = [];
    mediaDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
    vi.stubGlobal("MediaRecorder", undefined);
    vi.stubGlobal("SpeechRecognition", Recognition);
    vi.stubGlobal("webkitSpeechRecognition", undefined);
  });

  afterEach(() => {
    if (mediaDevices) Object.defineProperty(navigator, "mediaDevices", mediaDevices);
    else Reflect.deleteProperty(navigator, "mediaDevices");
  });

  it.each(["SpeechRecognition", "webkitSpeechRecognition"])("uses %s and waits for explicit confirmation of the edited transcript", async (api) => {
    vi.stubGlobal("SpeechRecognition", undefined);
    vi.stubGlobal(api, Recognition);
    const { slot, send, transcribeVoice } = await renderPanel({ voice: true });
    const button = slot.getByRole("button", { name: "Hold to talk" });
    fireEvent.keyDown(button, { key: " " });
    const rec = recognitions[0]!;
    expect(rec.start).toHaveBeenCalledTimes(1);
    expect(rec.lang).toBe(navigator.language);
    expect(rec.interimResults).toBe(false);
    expect(rec.continuous).toBe(true);
    act(() => rec.onresult?.({ results: [[{ transcript: " demo note " }], [{ transcript: "for later " }]] }));
    expect(slot.queryByRole("textbox", { name: /Your voice note/ })).toBeNull();
    expect(send).not.toHaveBeenCalled();
    fireEvent.keyUp(button, { key: " " });
    expect(rec.stop).toHaveBeenCalledTimes(1);
    act(() => rec.onend?.());
    const note = await slot.findByRole("textbox", { name: /Your voice note/ }) as HTMLTextAreaElement;
    expect(note.value).toBe("demo note  for later");
    expect(send).not.toHaveBeenCalled();
    expect(transcribeVoice).not.toHaveBeenCalled();
    fireEvent.change(note, { target: { value: "edited synthetic note" } });
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(slot.getByRole("button", { name: "Send as my message" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(sentText(send.mock.calls[0]!)).toBe("edited synthetic note");
  });

  it.each(["not-allowed", "service-not-allowed"])("discards recognized text after %s", async (error) => {
    const { slot, send } = await renderPanel({ voice: true });
    fireEvent.pointerDown(slot.getByRole("button", { name: "Hold to talk" }));
    expect(recognitions).toHaveLength(1);
    const rec = recognitions[0]!;
    act(() => {
      rec.onresult?.({ results: [[{ transcript: "discard this" }]] });
      rec.onerror?.({ error });
      rec.onend?.();
    });
    expect(slot.queryByRole("textbox", { name: /Your voice note/ })).toBeNull();
    expect(slot.getByRole("button", { name: "Hold to talk" })).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
  });

  it("aborts recognition on close and discards its pending transcript", async () => {
    const { slot, send, transcribeVoice } = await renderPanel({ voice: true });
    fireEvent.pointerDown(slot.getByRole("button", { name: "Hold to talk" }));
    const rec = recognitions[0]!;
    act(() => rec.onresult?.({ results: [[{ transcript: "unsent synthetic note" }]] }));
    slot.lifecycle.unmount();
    expect(rec.abort).toHaveBeenCalledTimes(1);
    expect(rec.onend).toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect(transcribeVoice).not.toHaveBeenCalled();
  });

  it("uses browser recognition only on the next hold after bb transcription fails, then waits for Send", async () => {
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] };
    const getUserMedia = vi.fn(async () => stream);
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
    class Recorder {
      state = "inactive";
      mimeType = "audio/webm";
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      constructor(readonly stream: unknown) {}
      start() { this.state = "recording"; }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob(["synthetic audio"]) });
        this.onstop?.();
      }
    }
    vi.stubGlobal("MediaRecorder", Recorder);
    const { slot, send, transcribeVoice } = await renderPanel({ voice: true, transcribe: new Error("offline transcription") });
    await act(async () => fireEvent.pointerDown(slot.getByRole("button", { name: "Hold to talk" })));
    fireEvent.pointerUp(slot.getByRole("button", { name: /Recording/ }));
    await slot.findByRole("button", { name: "Hold to talk" });
    expect(transcribeVoice).toHaveBeenCalledTimes(1);
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(recognitions).toHaveLength(0);
    expect(slot.queryByRole("textbox", { name: /Your voice note/ })).toBeNull();
    expect(send).not.toHaveBeenCalled();

    fireEvent.pointerDown(slot.getByRole("button", { name: "Hold to talk" }));
    expect(recognitions).toHaveLength(1);
    const rec = recognitions[0]!;
    act(() => rec.onresult?.({ results: [[{ transcript: "offline browser draft" }]] }));
    fireEvent.pointerUp(slot.getByRole("button", { name: /Recording/ }));
    act(() => rec.onend?.());
    expect((await slot.findByRole("textbox", { name: /Your voice note/ }) as HTMLTextAreaElement).value).toBe("offline browser draft");
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(transcribeVoice).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(slot.getByRole("button", { name: "Send as my message" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(sentText(send.mock.calls[0]!)).toBe("offline browser draft");
  });
});
