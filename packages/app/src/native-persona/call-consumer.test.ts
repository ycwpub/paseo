import { describe, expect, it } from "vitest";
import type { NativeCallSignal } from "./call-consumer.js";
import { NativeCallConsumer, type CallSystemPort } from "./call-consumer.js";
import {
  VIDEO_PRESETS,
  videoAttachmentStep,
  videoFits,
  videoPrepCandidates,
} from "./video-attach-prep.js";
import type { NativeHostClient } from "./host-runner.js";

function signal(partial: Partial<NativeCallSignal>): NativeCallSignal {
  return {
    id: partial.id ?? "signal",
    callId: partial.callId ?? "call",
    conversationId: partial.conversationId ?? "conversation",
    attempt: partial.attempt ?? 1,
    kind: partial.kind ?? "ring",
    title: partial.title ?? "title",
    mode: "call",
    expiresAt: partial.expiresAt ?? Date.now() + 60000,
  };
}

function system(): CallSystemPort {
  const calls: string[] = [];
  return {
    ownership: () => "system",
    reportIncoming: async (id, _name) => void calls.push(`ring:${id}`),
    join: async (id) => void calls.push(`join:${id}`),
    end: async (id, reason) => void calls.push(`end:${id}:${reason}`),
  };
}

describe("video attachment prep", () => {
  it("keeps files under the cap and picks the largest fitting preset", () => {
    expect(videoFits(100 << 20)).toBe(true);
    expect(videoFits(300 << 20)).toBe(false);
    expect(
      videoPrepCandidates([
        { preset: "AVAssetExportPreset1920x1080", bytes: 400 << 20 },
        { preset: "AVAssetExportPreset1280x720", bytes: 150 << 20 },
        { preset: "AVAssetExportPreset960x540", bytes: 80 << 20 },
      ]),
    ).toEqual(["AVAssetExportPreset1280x720", "AVAssetExportPreset960x540"]);
    expect(videoPrepCandidates([{ preset: VIDEO_PRESETS[0], bytes: 0 }])).toEqual([
      VIDEO_PRESETS[0],
    ]);
  });
  it("clamps progress and models each step", () => {
    expect(videoAttachmentStep(undefined, { kind: "reading" })).toEqual({ state: "reading" });
    expect(videoAttachmentStep(undefined, { kind: "compressing", progress: 2 })).toEqual({
      state: "compressing",
      progress: 1,
    });
    expect(videoAttachmentStep(undefined, { kind: "ready", name: "v.mp4", size: 10 })).toEqual({
      state: "ready",
      name: "v.mp4",
      size: 10,
    });
  });
});

describe("native call consumer", () => {
  function client(): NativeHostClient & { calls: unknown[] } {
    const calls: unknown[] = [];
    return {
      calls,
      personaQuery: async () => [],
      personaMutate: async (_module, operation, input) => {
        calls.push({ operation, input });
        return {};
      },
    };
  }

  it("rings, answers, becomes voice-ready and ends without impersonating a call", async () => {
    const c = client();
    let voiceStarted = false;
    const consumer = new NativeCallConsumer({
      client: c,
      system: system(),
      clock: { now: () => Date.now() },
      onVoiceStart: async () => (voiceStarted = true),
      onVoiceStop: async () => {},
    });
    const ring = signal({ id: "ring", kind: "ring" });
    (c.personaQuery as (m: never, o: never) => Promise<unknown>) = async (_m, operation) =>
      operation === "calls.signals" ? [ring] : undefined;
    await consumer.tick();
    expect(consumer.ringing.map((r) => r.callId)).toEqual(["call"]);
    const mutated = c.calls as { operation: string; input: { event?: string } }[];
    expect(mutated.some((m) => m.input.event === "ringing")).toBe(true);

    await consumer.answer("call");
    expect(mutated.some((m) => m.input.event === "answered")).toBe(true);

    (c.personaQuery as (m: never, o: never) => Promise<unknown>) = async (_m, operation) =>
      operation === "calls.signals"
        ? [signal({ id: "voice.start", kind: "voice.start" })]
        : undefined;
    await consumer.tick();
    expect(voiceStarted).toBe(true);
    expect(mutated.some((m) => m.input.event === "voice.ready")).toBe(true);

    await consumer.hangUp("call");
    expect(mutated.some((m) => m.input.event === "ended")).toBe(true);
  });

  it("times out an unanswered ring and never reports voice-ready", async () => {
    const c = client();
    let now = 1000;
    const consumer = new NativeCallConsumer({
      client: c,
      system: system(),
      clock: { now: () => now },
      onVoiceStart: async () => {
        throw new Error("must not start");
      },
      onVoiceStop: async () => {},
    });
    const ring = signal({ id: "ring", kind: "ring", expiresAt: now + 60000 });
    (c.personaQuery as (m: never, o: never) => Promise<unknown>) = async (_m, operation) =>
      operation === "calls.signals" ? [ring] : undefined;
    await consumer.tick();
    now = 1000 + 61000;
    await consumer.tick();
    const mutated = c.calls as { input: { event?: string } }[];
    expect(mutated.some((m) => m.input.event === "ring_timeout")).toBe(true);
    expect(mutated.some((m) => m.input.event === "voice.ready")).toBe(false);
  });
});
