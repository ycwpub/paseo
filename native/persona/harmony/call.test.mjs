import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
const require = createRequire(import.meta.url);
const ts = require("typescript");

function load(file) {
  const source = readFileSync(new URL(file, import.meta.url), "utf8");
  const result = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
    reportDiagnostics: true,
  });
  assert.deepEqual(result.diagnostics, []);
  return import("data:text/javascript;base64," + Buffer.from(result.outputText).toString("base64"));
}

const { NativeCallCenter } = await load("entry/src/main/ets/client/CallSignals.ts");
const { VIDEO_PRESETS, videoPrepCandidates, videoFits, videoAttachmentStep } = await load(
  "entry/src/main/ets/client/VideoAttach.ts",
);

function signal(partial) {
  return {
    id: partial.id ?? "signal",
    callId: partial.callId ?? "call",
    conversationId: partial.conversationId ?? "conversation",
    attempt: 1,
    kind: partial.kind ?? "ring",
    title: partial.title ?? "title",
    mode: "call",
    expiresAt: partial.expiresAt ?? Date.now() + 60000,
  };
}
function system() {
  const calls = [];
  return {
    ownership: () => "system",
    reportIncoming: async (id) => void calls.push(`ring:${id}`),
    join: async (id) => void calls.push(`join:${id}`),
    end: async (id, reason) => void calls.push(`end:${id}:${reason}`),
  };
}

test("Harmony video attachment prep mirrors the Apple ladder", () => {
  assert.equal(videoFits(100 << 20), true);
  assert.equal(videoFits(300 << 20), false);
  assert.deepEqual(
    videoPrepCandidates([
      { preset: VIDEO_PRESETS[0], bytes: 400 << 20 },
      { preset: VIDEO_PRESETS[1], bytes: 150 << 20 },
      { preset: VIDEO_PRESETS[2], bytes: 80 << 20 },
    ]),
    [VIDEO_PRESETS[1], VIDEO_PRESETS[2]],
  );
  assert.deepEqual(videoAttachmentStep({ kind: "compressing", progress: 3 }), {
    state: "compressing",
    progress: 1,
  });
});

test("Harmony urgent-call center rings, answers, becomes voice-ready and ends", async () => {
  let now = 1000;
  const responded = [];
  const transport = {
    queue: [signal({ id: "ring", kind: "ring", expiresAt: now + 60000 })],
    async pollSignals() {
      return this.queue;
    },
    async respond(signalId, eventId, event) {
      responded.push({ signalId, event });
    },
  };
  let voiceStarted = false;
  const center = new NativeCallCenter({
    transport,
    system: system(),
    clock: { now: () => now },
    onVoiceStart: async () => (voiceStarted = true),
    onVoiceStop: async () => {},
  });
  await center.tick();
  assert.deepEqual(
    center.ringing.map((r) => r.callId),
    ["call"],
  );
  assert.ok(responded.some((r) => r.event === "ringing"));

  await center.answer("call");
  assert.ok(responded.some((r) => r.event === "answered"));

  transport.queue = [signal({ id: "voice.start", kind: "voice.start", expiresAt: now + 60000 })];
  await center.tick();
  assert.equal(voiceStarted, true);
  assert.ok(responded.some((r) => r.event === "voice.ready"));

  await center.hangUp("call");
  assert.ok(responded.some((r) => r.event === "ended"));
});

test("Harmony urgent-call center times out an unanswered ring, never voice-ready", async () => {
  let now = 1000;
  const responded = [];
  const transport = {
    queue: [signal({ id: "ring", kind: "ring", expiresAt: now + 60000 })],
    async pollSignals() {
      return this.queue;
    },
    async respond(signalId, eventId, event) {
      responded.push(event);
    },
  };
  const center = new NativeCallCenter({
    transport,
    system: system(),
    clock: { now: () => now },
    onVoiceStart: async () => {
      throw new Error("must not start");
    },
    onVoiceStop: async () => {},
  });
  await center.tick();
  now = 1000 + 61000;
  await center.tick();
  assert.ok(responded.includes("ring_timeout"));
  assert.ok(!responded.includes("voice.ready"));
});
