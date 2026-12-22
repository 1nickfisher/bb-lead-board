// Host-only. The browser gets a short-lived join grant, never the project secret.
// The named worker rejects the phone room, and the phone worker rejects this room.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { AccessToken, RoomAgentDispatch, RoomConfiguration, TrackSource } from "livekit-server-sdk";
import { envFilePath, parseEnvFile } from "./cartesia";
import { geminiCallInput, type GeminiCallInput, type GeminiCallResult } from "./voice-contract";

const unavailable = { ok: false, reason: "LiveKit Cloud is not configured on the board host." } as const;

export async function startGeminiCall(input: GeminiCallInput): Promise<GeminiCallResult> {
  try {
    const { voice, boardContext, actions } = geminiCallInput.parse(input);
    const env = parseEnvFile(await readFile(envFilePath(), "utf8"));
    const { LIVEKIT_URL: url, LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret } = env;
    if (!key || !secret || !url || !/^wss:\/\/[a-z0-9-]+\.livekit\.cloud\/?$/i.test(url)) return unavailable;
    const room = "factory-gemini-" + randomUUID().replaceAll("-", "");
    const grant = new AccessToken(key, secret, { identity: "factory-desktop", ttl: 90 });
    grant.addGrant({
      roomJoin: true, room, canSubscribe: true, canPublish: true,
      canPublishSources: [TrackSource.MICROPHONE], canPublishData: false,
    });
    grant.roomConfig = new RoomConfiguration({
      maxParticipants: 2, emptyTimeout: 60, departureTimeout: 10,
      agents: [new RoomAgentDispatch({ agentName: "factory-gemini", metadata: JSON.stringify({ voice, boardContext, ...(actions === true ? { actions: true } : {}) }) })],
    });
    return { ok: true, url, room, token: await grant.toJwt() };
  } catch {
    return unavailable;
  }
}
