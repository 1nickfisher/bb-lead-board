import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { cartesiaRequest, parseEnvFile } from "./lib/cartesia";

// Synthetic values only: never a real key.
const FAKE_KEY = "fake-key-for-tests";

let dir: string;
let envFile: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lead-board-host-"));
  envFile = join(dir, "brain.env");
  vi.stubEnv("BB_VOICE_ENV_FILE", envFile);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

async function harness() {
  const { default: entry } = await import("./host");
  return experimental_createHostEntryHarness(entry, {
    experimental_paths: { dataDir: join(dir, "data"), tempDir: join(dir, "tmp") },
  });
}

describe("parseEnvFile", () => {
  it("reads KEY=VALUE lines, quotes and export, ignoring comments", () => {
    expect(
      parseEnvFile('# c\nexport CARTESIA_API_KEY="abc"\nCARTESIA_VOICE_ID=v1 # trailing\nEMPTY=\nOTHER=\'x y\'\n'),
    ).toEqual({ CARTESIA_API_KEY: "abc", CARTESIA_VOICE_ID: "v1", EMPTY: "", OTHER: "x y" });
  });
});

describe("cartesiaRequest", () => {
  it("asks Cartesia for an mp3 of the text in bb-voice's voice", () => {
    const request = cartesiaRequest({ apiKey: FAKE_KEY, voiceId: "voice-1", model: "sonic-3" }, "Hello there.");
    expect(request.url).toBe("https://api.cartesia.ai/tts/bytes");
    expect(request.init.method).toBe("POST");
    expect((request.init.headers as Record<string, string>)["X-API-Key"]).toBe(FAKE_KEY);
    expect(JSON.parse(String(request.init.body))).toEqual({
      model_id: "sonic-3",
      transcript: "Hello there.",
      voice: { mode: "id", id: "voice-1" },
      output_format: { container: "mp3", sample_rate: 44100, bit_rate: 128000 },
      language: "en",
    });
  });
});

describe("host entry", () => {
  it("reports the voice unavailable without a key or voice id", async () => {
    writeFileSync(envFile, "CARTESIA_API_KEY=\n");
    const host = await harness();
    expect(await host.experimental_call("status", {})).toEqual({
      available: false,
      reason: "bb-voice has no Cartesia key or voice id on this host",
    });
    expect(await host.experimental_call("speak", { text: "Hi." })).toEqual({
      ok: false,
      reason: "bb-voice has no Cartesia key or voice id on this host",
    });
    await host.experimental_dispose();
  });

  it("speaks with the key from the host and caches the clip", async () => {
    writeFileSync(envFile, `CARTESIA_API_KEY=${FAKE_KEY}\nCARTESIA_VOICE_ID=voice-1\n`);
    const fetch = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const host = await harness();
    expect(await host.experimental_call("status", {})).toEqual({ available: true, reason: null });
    const first = await host.experimental_call("speak", { text: "Hi." });
    expect(first).toEqual({ ok: true, mimeType: "audio/mpeg", audio: "AQID" });
    expect(await host.experimental_call("speak", { text: "Hi." })).toEqual(first);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(readdirSync(join(dir, "data", "speech"))).toHaveLength(1);
    await host.experimental_dispose();
  });

  it("never returns the key in an error", async () => {
    writeFileSync(envFile, `CARTESIA_API_KEY=${FAKE_KEY}\nCARTESIA_VOICE_ID=voice-1\n`);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(`bad key ${FAKE_KEY}`, { status: 401 })),
    );
    const host = await harness();
    const result = await host.experimental_call("speak", { text: "Hi." });
    expect(result).toEqual({ ok: false, reason: "Cartesia answered 401" });
    expect(JSON.stringify(result)).not.toContain(FAKE_KEY);
    await host.experimental_dispose();
  });

  it("reports a network failure without details", async () => {
    writeFileSync(envFile, `CARTESIA_API_KEY=${FAKE_KEY}\nCARTESIA_VOICE_ID=voice-1\n`);
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error(`boom ${FAKE_KEY}`))));
    const host = await harness();
    expect(await host.experimental_call("speak", { text: "Hi." })).toEqual({
      ok: false,
      reason: "Cartesia could not be reached",
    });
    await host.experimental_dispose();
  });
});

describe("desktop LiveKit grant", () => {
  it("creates a fresh, narrowly scoped room for each request", async () => {
    const { TokenVerifier } = await import("livekit-server-sdk");
    const secret = "synthetic-test-secret-".repeat(3);
    writeFileSync(envFile, `LIVEKIT_URL=wss://fixture.livekit.cloud\nLIVEKIT_API_KEY=test\nLIVEKIT_API_SECRET=${secret}\n`);
    const host = await harness();
    const grant = async () => await host.experimental_call("startGeminiCall", {}) as {ok: boolean; room: string; token: string};
    const first = await grant();
    expect(first.ok).toBe(true);
    expect(first.room).toMatch(/^factory-gemini-[0-9a-f]{32}$/);
    expect((await grant()).room).not.toEqual(first.room);
    const claims = await new TokenVerifier("test", secret).verify(first.token);
    expect(claims).toMatchObject({
      sub: "factory-desktop",
      video: { roomJoin: true, room: first.room, canPublishSources: ["microphone"], canPublishData: false, canSubscribe: true },
      roomConfig: { maxParticipants: 2, agents: [{agentName: "factory-gemini", metadata: JSON.stringify({ voice: "Sulafat", boardContext: false })}] },
    });
    expect(JSON.parse(Buffer.from(first.token.split(".")[1]!, "base64url").toString()).exp).toBeLessThanOrEqual(Math.ceil(Date.now() / 1000) + 90);
    const selected = await host.experimental_call("startGeminiCall", { voice: "Kore", boardContext: true }) as { token: string };
    const selectedClaims = await new TokenVerifier("test", secret).verify(selected.token);
    expect(selectedClaims.roomConfig?.agents?.[0]?.metadata).toBe(JSON.stringify({ voice: "Kore", boardContext: true }));
    expect(selectedClaims.roomConfig?.metadata).toBe("");
    const actionGrant = await host.experimental_call("startGeminiCall", { voice: "Kore", boardContext: false, actions: true }) as { token: string };
    const actionClaims = await new TokenVerifier("test", secret).verify(actionGrant.token);
    expect(actionClaims.roomConfig?.agents?.[0]?.metadata).toBe(JSON.stringify({ voice: "Kore", boardContext: false, actions: true }));
    await expect(host.experimental_call("startGeminiCall", { actions: false } as never)).rejects.toThrow();
  });
  it("fails closed for a missing or unexpected LiveKit service", async () => {
    const host = await harness();
    for (const url of ["", "wss://fixture.livekit.cloud.other.test"]) {
      writeFileSync(envFile, `LIVEKIT_URL=${url}\nLIVEKIT_API_KEY=test\nLIVEKIT_API_SECRET=synthetic-test-secret\n`);
      expect(await host.experimental_call("startGeminiCall", {})).toMatchObject({ok: false});
    }
  });
});
