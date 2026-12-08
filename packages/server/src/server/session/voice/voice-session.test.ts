import { Readable } from "node:stream";
import type { VoiceSpeakHandler } from "../../voice-types.js";
import { EventEmitter } from "node:events";
import pino from "pino";
import { describe, expect, test, vi } from "vitest";

import { VoiceSession, type VoiceSessionHost } from "./voice-session.js";
import type { ManagedAgent } from "../../agent/agent-manager.js";
import type { SessionOutboundMessage } from "../../messages.js";
import type {
  SpeechToTextProvider,
  TextToSpeechProvider,
  StreamingTranscriptionCommittedEvent,
  StreamingTranscriptionEvent,
  StreamingTranscriptionSession,
} from "../../speech/speech-provider.js";
import type {
  TurnDetectionProvider,
  TurnDetectionSession,
} from "../../speech/turn-detection-provider.js";

const VOICE_AGENT_ID = "11111111-1111-4111-8111-111111111111";

class FakeVoiceTurnDetectionSession extends EventEmitter implements TurnDetectionSession {
  public readonly requiredSampleRate = 16000;

  async connect(): Promise<void> {}

  appendPcm16(_chunk: Buffer): void {}

  flush(): void {}
  reset(): void {}
  close(): void {}
}

class FakeVoiceSttSession extends EventEmitter implements StreamingTranscriptionSession {
  public readonly requiredSampleRate = 16000;
  public commitCount = 0;

  async connect(): Promise<void> {}

  appendPcm16(_pcm16le: Buffer): void {}

  commit(): void {
    this.commitCount += 1;
  }

  clear(): void {}
  close(): void {}

  emitCommitted(event: StreamingTranscriptionCommittedEvent): void {
    this.emit("committed", event);
  }

  emitTranscript(event: StreamingTranscriptionEvent): void {
    this.emit("transcript", event);
  }
}

interface FakeVoiceHost extends VoiceSessionHost {
  readonly emitted: SessionOutboundMessage[];
  readonly spokenInput: Array<{ agentId: string; text: string }>;
}

function createFakeHost(): FakeVoiceHost {
  const emitted: SessionOutboundMessage[] = [];
  const spokenInput: Array<{ agentId: string; text: string }> = [];
  return {
    emitted,
    spokenInput,
    emit: (msg) => {
      emitted.push(msg);
    },
    loadAgent: async (agentId) =>
      ({ id: agentId, config: { systemPrompt: undefined } }) as unknown as ManagedAgent,
    reloadAgentSession: async (agentId) => ({ id: agentId }) as unknown as ManagedAgent,
    sendSpokenInput: async (agentId, text) => {
      spokenInput.push({ agentId, text });
    },
    interruptAgentIfRunning: async () => {},
    hasActiveAgentRun: () => false,
  };
}

function createVoiceSession(param: TextToSpeechProvider | FakeVoiceHost | null = null) {
  let speakHandler: VoiceSpeakHandler | undefined;
  const host = param !== null && "loadAgent" in param ? param : createFakeHost();
  const tts = param !== null && "loadAgent" in param ? null : param;
  const detector = new FakeVoiceTurnDetectionSession();
  const sttSession = new FakeVoiceSttSession();
  const stt = {
    id: "local",
    createSession: vi.fn(() => sttSession),
    close: vi.fn(),
    disconnect: vi.fn(),
  } satisfies SpeechToTextProvider & { close(): void; disconnect(): void };
  const turnDetection = {
    id: "local",
    createSession: vi.fn(() => detector),
    close: vi.fn(),
    disconnect: vi.fn(),
  } satisfies TurnDetectionProvider & { close(): void; disconnect(): void };
  const voiceSession = new VoiceSession({
    host,
    logger: pino({ level: "silent" }),
    sessionId: "voice-session-test",
    sttLanguage: "en",
    tts,
    voiceBridge: {
      registerVoiceSpeakHandler: (_id, handler) => {
        speakHandler = handler;
      },
    },
    stt,
    voice: { turnDetection },
  });
  return {
    voiceSession,
    detector,
    sttSession,
    host,
    stt,
    turnDetection,
    speak: (args: Parameters<VoiceSpeakHandler>[0]) => {
      if (!speakHandler) throw new Error("Voice speak handler not registered");
      return speakHandler(args);
    },
  };
}

function isAudioOutput(message: SessionOutboundMessage): boolean {
  return message.type === "audio_output";
}

async function waitForAudioOutput(host: FakeVoiceHost): Promise<void> {
  await vi.waitFor(() => expect(host.emitted.filter(isAudioOutput)).toHaveLength(1));
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("VoiceSession streaming transcription", () => {
  test("interrupts playback and the agent on speech detection without partial transcripts", async () => {
    const tts: TextToSpeechProvider = {
      async synthesizeSpeech() {
        return { stream: Readable.from([Buffer.from("audio")]), format: "pcm;rate=24000" };
      },
    };
    const { voiceSession, detector, host, speak } = createVoiceSession(tts);
    const interrupted: string[] = [];
    async function recordInterruption(agentId: string) {
      interrupted.push(agentId);
    }
    host.interruptAgentIfRunning = recordInterruption;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    const playback = speak({ text: "A spoken response." });
    try {
      await waitForAudioOutput(host);
      detector.emit("speech_started");
      await settle();
      expect(host.emitted).toContainEqual({
        type: "voice_input_state",
        payload: { isSpeaking: true },
      });
      expect(interrupted).toEqual([VOICE_AGENT_ID]);
      await playback;
    } finally {
      await voiceSession.cleanup();
      await playback.catch(() => {});
    }
  });

  test("session abort stops later audio even when the speak tool supplies its own signal", async () => {
    const tts: TextToSpeechProvider = {
      async synthesizeSpeech() {
        return { stream: Readable.from([Buffer.from("audio")]), format: "pcm;rate=24000" };
      },
    };
    const { voiceSession, host, speak } = createVoiceSession(tts);
    const external = new AbortController();
    let abortRequested = false;
    const emit = host.emit;
    function acknowledgeLaterAudio(message: SessionOutboundMessage) {
      emit(message);
      if (message.type === "audio_output" && abortRequested)
        voiceSession.handleAudioPlayed(message.payload.id);
    }
    host.emit = acknowledgeLaterAudio;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    const playback = speak({
      text: "First sentence. Second sentence. Third sentence.",
      signal: external.signal,
    });
    try {
      await waitForAudioOutput(host);
      abortRequested = true;
      await voiceSession.handleAbort();
      await playback;
      expect(host.emitted.filter(isAudioOutput)).toHaveLength(1);
      expect(external.signal.aborted).toBe(false);
    } finally {
      external.abort();
      await voiceSession.cleanup();
      await playback.catch(() => {});
    }
  });

  test.each(["pending", "settled"] as const)(
    "B14 transition cleanup retains %s failure across queued work and rejects late admission",
    async (failureState) => {
      const host = createFakeHost();
      const firstEntered = deferred();
      const secondEntered = deferred();
      const firstRelease = deferred();
      const secondRelease = deferred();
      const failure = new Error("admitted transition failed");
      const originalLoad = host.loadAgent;
      vi.spyOn(host, "loadAgent")
        .mockImplementationOnce(async () => {
          firstEntered.resolve();
          await firstRelease.promise;
          throw failure;
        })
        .mockImplementationOnce(async (agentId) => {
          secondEntered.resolve();
          await secondRelease.promise;
          return originalLoad(agentId);
        });
      const { voiceSession, stt, turnDetection } = createVoiceSession(host);
      const first = voiceSession
        .handleSetVoiceMode(true, VOICE_AGENT_ID)
        .catch((error: unknown) => error);
      await firstEntered.promise;
      if (failureState === "settled") {
        firstRelease.resolve();
        expect(await first).toBe(failure);
      }
      const second = voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "second");
      if (failureState === "settled") await secondEntered.promise;
      const third = voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "third");
      let settled = false;
      const cleaning = voiceSession.cleanup().then(
        () => {
          settled = true;
          return undefined;
        },
        (error: unknown) => {
          settled = true;
          return error;
        },
      );
      const again = voiceSession.cleanup();
      const late = voiceSession
        .handleSetVoiceMode(true, VOICE_AGENT_ID)
        .catch((error: unknown) => error);
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(settled).toBe(false);
        firstRelease.resolve();
        secondRelease.resolve();
        expect(await first).toBe(failure);
        expect(await cleaning).toBe(failure);
        await expect(again).rejects.toBe(failure);
        await Promise.all([second, third]);
        expect(await late).toEqual(new Error("Voice session is closing"));
        expect(host.loadAgent).toHaveBeenCalledTimes(failureState === "pending" ? 1 : 2);
        expect(stt.createSession).not.toHaveBeenCalled();
        expect(turnDetection.createSession).not.toHaveBeenCalled();
        expect(stt.close).not.toHaveBeenCalled();
        expect(turnDetection.close).not.toHaveBeenCalled();
        expect(host.emitted.filter((msg) => msg.type === "set_voice_mode_response")).toEqual([
          expect.objectContaining({
            payload: expect.objectContaining({ requestId: "second", accepted: false }),
          }),
          expect.objectContaining({
            payload: expect.objectContaining({ requestId: "third", accepted: false }),
          }),
        ]);
      } finally {
        firstRelease.resolve();
        secondRelease.resolve();
        await Promise.allSettled([first, second, third, late, cleaning, again]);
      }
    },
  );

  test("B14 transition successful recovery does not contaminate normal cleanup", async () => {
    const host = createFakeHost();
    const failure = new Error("old enable failure");
    vi.spyOn(host, "loadAgent").mockRejectedValueOnce(failure);
    const { voiceSession, sttSession, detector, stt, turnDetection } = createVoiceSession(host);
    const sttClose = vi.spyOn(sttSession, "close");
    const detectorClose = vi.spyOn(detector, "close");
    await expect(voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID)).rejects.toBe(failure);
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "recovered");
    expect(voiceSession.isActiveForAgent(VOICE_AGENT_ID)).toBe(true);
    await expect(voiceSession.cleanup()).resolves.toBeUndefined();
    await expect(voiceSession.cleanup()).resolves.toBeUndefined();
    expect(sttClose).toHaveBeenCalledOnce();
    expect(detectorClose).toHaveBeenCalledOnce();
    expect(stt.close).not.toHaveBeenCalled();
    expect(turnDetection.close).not.toHaveBeenCalled();
  });

  test("B14 transition requestId failure remains a response and late rejection does not poison cleanup", async () => {
    const host = createFakeHost();
    const failure = new Error("response-only enable failure");
    vi.spyOn(host, "loadAgent").mockRejectedValueOnce(failure);
    const { voiceSession } = createVoiceSession(host);
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "failed-request");
    const cleaning = voiceSession.cleanup();
    await expect(voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID)).rejects.toThrow(
      "Voice session is closing",
    );
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "late-request");
    await expect(cleaning).resolves.toBeUndefined();
    expect(host.emitted.filter((msg) => msg.type === "set_voice_mode_response")).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          requestId: "failed-request",
          accepted: false,
          error: failure.message,
        }),
      }),
      expect.objectContaining({
        payload: expect.objectContaining({
          requestId: "late-request",
          accepted: false,
          error: "Voice session is closing",
        }),
      }),
    ]);
  });

  test("B14 E1 detector failure still joins dictation and releases voice registration", async () => {
    const host = createFakeHost();
    const detector = new FakeVoiceTurnDetectionSession();
    const voiceStt = new FakeVoiceSttSession();
    const dictationStt = new FakeVoiceSttSession();
    const release = deferred();
    const entered = deferred();
    const error = new Error("owned detector close failed");
    const detectorClose = vi.spyOn(detector, "close").mockImplementation(() => {
      detector.removeAllListeners();
      throw error;
    });
    const dictationClose = vi.spyOn(dictationStt, "close").mockImplementation(() => {
      dictationStt.removeAllListeners();
    });
    vi.spyOn(dictationStt, "connect").mockImplementation(async () => {
      entered.resolve();
      await release.promise;
    });
    const unregister = vi.fn();
    const sharedClose = vi.fn();
    const sharedProvider = { id: "voice", createSession: () => voiceStt, close: sharedClose };
    const voiceSession = new VoiceSession({
      host,
      logger: pino({ level: "silent" }),
      sessionId: "e1-detector",
      tts: null,
      stt: sharedProvider,
      voice: { turnDetection: { id: "detector", createSession: () => detector } },
      dictation: { stt: { id: "dictation", createSession: () => dictationStt } },
      voiceBridge: { unregisterVoiceSpeakHandler: unregister },
    });
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    const starting = voiceSession.handleDictationStreamStart({
      type: "dictation_stream_start",
      dictationId: "held",
      format: "pcm;rate=16000",
    });
    await entered.promise;
    let settled = false;
    const cleaning = voiceSession.cleanup().catch((reason: unknown) => {
      settled = true;
      return reason;
    });
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      const heldSettled = settled;
      release.resolve();
      await starting;
      expect(await cleaning).toBe(error);
      expect(heldSettled).toBe(false);
      expect(detectorClose).toHaveBeenCalledTimes(1);
      expect(dictationClose).toHaveBeenCalledTimes(1);
      expect(dictationStt.eventNames()).toEqual([]);
      expect(unregister).toHaveBeenCalledWith(VOICE_AGENT_ID);
      expect(sharedClose).not.toHaveBeenCalled();
      await expect(voiceSession.cleanup()).rejects.toBe(error);
    } finally {
      release.resolve();
      await starting;
      await cleaning;
    }
  });

  test.each(["resolve", "reject"] as const)(
    "B14 LC4 cleanup joins pending dictation %s and freezes public entry points",
    async (result) => {
      const host = createFakeHost();
      const sttSession = new FakeVoiceSttSession();
      const release = deferred();
      const entered = deferred();
      const connect = vi.spyOn(sttSession, "connect").mockImplementation(async () => {
        entered.resolve();
        await release.promise;
        if (result === "reject") throw new Error("dictation connect failed");
      });
      const close = vi.spyOn(sttSession, "close").mockImplementation(() => {
        sttSession.removeAllListeners();
      });
      const append = vi.spyOn(sttSession, "appendPcm16");
      const provider = {
        id: "local",
        createSession: vi.fn(() => sttSession),
        close: vi.fn(),
      };
      const voiceSession = new VoiceSession({
        host,
        logger: pino({ level: "silent" }),
        sessionId: "lc4",
        tts: null,
        stt: null,
        dictation: { stt: provider },
      });
      const startMessage = {
        type: "dictation_stream_start" as const,
        dictationId: "held",
        format: "pcm;rate=16000",
      };
      const starting = voiceSession.handleDictationStreamStart(startMessage);
      await entered.promise;
      let cleaned = false;
      const cleaning = voiceSession.cleanup().then(() => {
        cleaned = true;
        return undefined;
      });
      const cleaningAgain = voiceSession.cleanup();
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(cleaned).toBe(false);
        await voiceSession.handleDictationStreamStart({ ...startMessage, dictationId: "late" });
        release.resolve();
        await Promise.all([starting, cleaning, cleaningAgain]);
        await voiceSession.handleDictationChunk({
          dictationId: "held",
          seq: 0,
          audioBase64: "AAAA",
          format: startMessage.format,
        });
        await voiceSession.handleDictationFinish("held", 0);
        voiceSession.handleDictationCancel("held");
        expect(host.emitted).toEqual([]);
        expect(provider.createSession).toHaveBeenCalledTimes(1);
        expect(connect).toHaveBeenCalledTimes(1);
        expect(close).toHaveBeenCalledTimes(1);
        expect(append).not.toHaveBeenCalled();
        expect(sttSession.eventNames()).toEqual([]);
        expect(provider.close).not.toHaveBeenCalled();
      } finally {
        release.resolve();
        await Promise.all([starting, cleaning, cleaningAgain]);
        await voiceSession.cleanup();
      }
    },
  );

  test("B14 QUALITY-02 cleanup joins an already disabling session without late acceptance", async () => {
    const host = createFakeHost();
    const { voiceSession, sttSession, detector } = createVoiceSession(host);
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "connected");
    host.emitted.length = 0;
    const entered = deferred();
    const release = deferred();
    const originalReload = host.reloadAgentSession;
    host.reloadAgentSession = vi.fn(async (agentId, overrides) => {
      entered.resolve();
      await release.promise;
      return originalReload(agentId, overrides);
    });
    const sttClose = vi.spyOn(sttSession, "close");
    const detectorClose = vi.spyOn(detector, "close");
    const disabling = voiceSession.handleSetVoiceMode(false, undefined, "disabling");
    await entered.promise;
    let cleaned = false;
    const cleanup = voiceSession.cleanup().then(() => {
      cleaned = true;
      return undefined;
    });
    const cleanupAgain = voiceSession.cleanup();
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(cleaned).toBe(false);
      release.resolve();
      await Promise.all([disabling, cleanup, cleanupAgain]);
      expect(sttClose).toHaveBeenCalledTimes(1);
      expect(detectorClose).toHaveBeenCalledTimes(1);
      expect(host.reloadAgentSession).toHaveBeenCalledTimes(1);
      expect(host.emitted).toEqual([
        expect.objectContaining({
          type: "set_voice_mode_response",
          payload: expect.objectContaining({ enabled: false, accepted: false }),
        }),
      ]);
    } finally {
      release.resolve();
      await Promise.all([disabling, cleanup, cleanupAgain]);
    }
  });

  test.each(["duplicate", "disable"] as const)(
    "B14 QUALITY-02 %s enable transition owns a single held startup",
    async (action) => {
      const { voiceSession, sttSession, detector, stt, turnDetection, host } = createVoiceSession();
      const entered = deferred();
      const release = deferred();
      vi.spyOn(sttSession, "connect").mockImplementation(async () => {
        entered.resolve();
        await release.promise;
      });
      const sttClose = vi.spyOn(sttSession, "close");
      const detectorConnect = vi.spyOn(detector, "connect");
      const enabling = voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "first");
      await entered.promise;
      let finished = false;
      const next = voiceSession
        .handleSetVoiceMode(action === "duplicate", VOICE_AGENT_ID, "next")
        .then(() => {
          finished = true;
          return undefined;
        });
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(finished).toBe(false);
        expect(stt.createSession).toHaveBeenCalledTimes(1);
        expect(turnDetection.createSession).toHaveBeenCalledTimes(1);
        release.resolve();
        await Promise.all([enabling, next]);
        expect(stt.createSession).toHaveBeenCalledTimes(1);
        expect(detectorConnect).toHaveBeenCalledTimes(action === "duplicate" ? 1 : 0);
        expect(voiceSession.isActiveForAgent(VOICE_AGENT_ID)).toBe(action === "duplicate");
        if (action === "disable") {
          expect(sttClose).toHaveBeenCalledTimes(1);
          expect(host.emitted).not.toContainEqual(
            expect.objectContaining({
              type: "set_voice_mode_response",
              payload: expect.objectContaining({ enabled: true, accepted: true }),
            }),
          );
        }
      } finally {
        release.resolve();
        await Promise.all([enabling, next]);
        await voiceSession.cleanup();
      }
    },
  );

  test("B14 QUALITY-02 failed startup restores the agent and releases bridge ownership", async () => {
    const host = createFakeHost();
    const reload = vi.spyOn(host, "reloadAgentSession");
    const sttSession = new FakeVoiceSttSession();
    const detector = new FakeVoiceTurnDetectionSession();
    const sttClose = vi.spyOn(sttSession, "close");
    const detectorClose = vi.spyOn(detector, "close");
    vi.spyOn(sttSession, "connect").mockRejectedValue(new Error("startup failed"));
    const unregister = vi.fn();
    const unregisterContext = vi.fn();
    const voiceSession = new VoiceSession({
      host,
      logger: pino({ level: "silent" }),
      sessionId: "failed-start",
      tts: null,
      stt: { id: "local", createSession: () => sttSession },
      voice: { turnDetection: { id: "local", createSession: () => detector } },
      voiceBridge: {
        registerVoiceSpeakHandler: vi.fn(),
        registerVoiceCallerContext: vi.fn(),
        unregisterVoiceSpeakHandler: unregister,
        unregisterVoiceCallerContext: unregisterContext,
      },
    });
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "failure");
    try {
      expect(sttClose).toHaveBeenCalledTimes(1);
      expect(detectorClose).toHaveBeenCalledTimes(1);
      expect(unregister).toHaveBeenCalledWith(VOICE_AGENT_ID);
      expect(unregisterContext).toHaveBeenCalledWith(VOICE_AGENT_ID);
      expect(reload).toHaveBeenCalledTimes(2);
      expect(
        voiceSession as unknown as { voiceTurnController: unknown; voiceModeAgentId: unknown },
      ).toMatchObject({ voiceTurnController: null, voiceModeAgentId: null });
    } finally {
      await voiceSession.cleanup();
    }
  });

  test.each(["stt", "detector"] as const)(
    "B14 QUALITY-02 cleanup joins held %s connect and freezes public enable",
    async (held) => {
      const { voiceSession, detector, sttSession, host, stt, turnDetection } = createVoiceSession();
      const entered = deferred();
      const release = deferred();
      const detectorConnect = vi.spyOn(detector, "connect");
      vi.spyOn(held === "stt" ? sttSession : detector, "connect").mockImplementation(async () => {
        entered.resolve();
        await release.promise;
      });
      const sttClose = vi.spyOn(sttSession, "close");
      const detectorClose = vi.spyOn(detector, "close");
      const enabling = voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "held-enable");
      await entered.promise;
      let cleaned = false;
      const cleanup = voiceSession.cleanup().then(() => {
        cleaned = true;
        return undefined;
      });
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(cleaned).toBe(false);
        expect(sttClose).not.toHaveBeenCalled();
        expect(detectorClose).not.toHaveBeenCalled();
        const late = voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "late-enable");
        release.resolve();
        await Promise.all([cleanup, enabling, late]);
        expect(detectorConnect).toHaveBeenCalledTimes(held === "stt" ? 0 : 1);
        expect(sttClose).toHaveBeenCalledTimes(1);
        expect(detectorClose).toHaveBeenCalledTimes(1);
        expect(voiceSession.isActiveForAgent(VOICE_AGENT_ID)).toBe(false);
        expect(
          voiceSession as unknown as { voiceTurnController: unknown; isVoiceMode: boolean },
        ).toMatchObject({ voiceTurnController: null, isVoiceMode: false });
        expect(host.emitted.filter((msg) => msg.type === "set_voice_mode_response")).toEqual([
          expect.objectContaining({
            payload: expect.objectContaining({ accepted: false, enabled: false }),
          }),
          expect.objectContaining({
            payload: expect.objectContaining({ accepted: false, enabled: false }),
          }),
        ]);
        expect(stt.close).not.toHaveBeenCalled();
        expect(stt.disconnect).not.toHaveBeenCalled();
        expect(turnDetection.close).not.toHaveBeenCalled();
        expect(turnDetection.disconnect).not.toHaveBeenCalled();
      } finally {
        release.resolve();
        await Promise.all([cleanup, enabling]);
        await voiceSession.cleanup();
      }
    },
  );

  test("B14 QUALITY-02 cleanup joins pending agent reload before any controller creation", async () => {
    const host = createFakeHost();
    const entered = deferred();
    const release = deferred();
    const originalReload = host.reloadAgentSession;
    host.reloadAgentSession = vi.fn(async (agentId, overrides) => {
      if (overrides.systemPrompt?.includes("speak")) {
        entered.resolve();
        await release.promise;
      }
      return originalReload(agentId, overrides);
    });
    const { voiceSession, stt, turnDetection } = createVoiceSession(host);
    const enabling = voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "reload-enable");
    await entered.promise;
    let cleaned = false;
    const cleanup = voiceSession.cleanup().then(() => {
      cleaned = true;
      return undefined;
    });
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(cleaned).toBe(false);
      release.resolve();
      await Promise.all([cleanup, enabling]);
      expect(stt.createSession).not.toHaveBeenCalled();
      expect(turnDetection.createSession).not.toHaveBeenCalled();
      expect(voiceSession.isActiveForAgent(VOICE_AGENT_ID)).toBe(false);
      expect(host.emitted).toContainEqual(
        expect.objectContaining({
          type: "set_voice_mode_response",
          payload: expect.objectContaining({ requestId: "reload-enable", accepted: false }),
        }),
      );
    } finally {
      release.resolve();
      await Promise.all([cleanup, enabling]);
      await voiceSession.cleanup();
    }
  });

  test("surfaces a refused voice-mode agent interruption", async () => {
    const { voiceSession, host } = createVoiceSession();
    host.interruptAgentIfRunning = vi.fn(async () => {
      throw new Error("active run cancellation was not acknowledged");
    });

    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    await expect(voiceSession.handleAbort()).rejects.toThrow(
      "active run cancellation was not acknowledged",
    );
    expect(host.interruptAgentIfRunning).toHaveBeenCalledWith(VOICE_AGENT_ID);
    expect(host.emitted).toContainEqual(
      expect.objectContaining({
        type: "activity_log",
        payload: expect.objectContaining({
          type: "error",
          content: "Voice interruption failed: active run cancellation was not acknowledged",
          metadata: { voiceAbortFailed: true },
        }),
      }),
    );

    await voiceSession.cleanup();
  });

  test("delivers the streaming final transcript to the agent exactly once", async () => {
    const { voiceSession, detector, sttSession, host } = createVoiceSession();

    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    detector.emit("speech_started");
    await settle();
    detector.emit("speech_stopped");
    await settle();
    sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
    sttSession.emitTranscript({
      segmentId: "segment-1",
      transcript: "ship the streaming final",
      isFinal: true,
      language: "en",
      avgLogprob: -0.1,
      isLowConfidence: false,
    });
    await settle();

    expect(sttSession.commitCount).toBe(1);
    expect(host.spokenInput).toEqual([
      { agentId: VOICE_AGENT_ID, text: "ship the streaming final" },
    ]);
    expect(host.emitted).toContainEqual(
      expect.objectContaining({
        type: "transcription_result",
        payload: expect.objectContaining({
          text: "ship the streaming final",
          language: "en",
          avgLogprob: -0.1,
        }),
      }),
    );

    await voiceSession.cleanup();
  });

  test("emits an empty transcript on finalization timeout without submitting to the agent", async () => {
    vi.useFakeTimers();
    try {
      const { voiceSession, detector, sttSession, host } = createVoiceSession();

      await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
      detector.emit("speech_started");
      await settle();
      detector.emit("speech_stopped");
      await settle();
      sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });

      await vi.advanceTimersByTimeAsync(10_000);
      await settle();

      expect(host.spokenInput).toEqual([]);
      expect(host.emitted).toContainEqual(
        expect.objectContaining({
          type: "transcription_result",
          payload: expect.objectContaining({ text: "" }),
        }),
      );

      await voiceSession.cleanup();
    } finally {
      vi.useRealTimers();
    }
  });

  test("filters a low-confidence streaming final without submitting to the agent", async () => {
    const { voiceSession, detector, sttSession, host } = createVoiceSession();

    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    detector.emit("speech_started");
    await settle();
    detector.emit("speech_stopped");
    await settle();
    sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
    sttSession.emitTranscript({
      segmentId: "segment-1",
      transcript: "background noise",
      isFinal: true,
      avgLogprob: -2.5,
      isLowConfidence: true,
    });
    await settle();

    expect(host.spokenInput).toEqual([]);
    expect(host.emitted).toContainEqual(
      expect.objectContaining({
        type: "transcription_result",
        payload: expect.objectContaining({
          text: "",
          avgLogprob: -2.5,
          isLowConfidence: true,
        }),
      }),
    );

    await voiceSession.cleanup();
  });

  test("rejects set_voice_mode and cleans up voice bridge when speak capability check fails", async () => {
    const events: string[] = [];
    const host = createFakeHost();
    const reloadOptions: Array<unknown> = [];
    host.reloadAgentSession = async (_agentId, _overrides, options) => {
      reloadOptions.push(options);
      throw new Error(
        "Voice mode is unavailable for provider 'pi': the session does not expose Paseo's 'speak' tool",
      );
    };
    const voiceSession = new VoiceSession({
      host,
      logger: pino({ level: "silent" }),
      sessionId: "voice-capability-reject-test",
      sttLanguage: "en",
      tts: null,
      stt: { id: "local", createSession: vi.fn(() => new FakeVoiceSttSession()) },
      voice: {
        turnDetection: {
          id: "local",
          createSession: vi.fn(() => new FakeVoiceTurnDetectionSession()),
        },
      },
      voiceBridge: {
        registerVoiceSpeakHandler: (id) => events.push(`register-speak:${id}`),
        unregisterVoiceSpeakHandler: (id) => events.push(`unregister-speak:${id}`),
        registerVoiceCallerContext: (id) => events.push(`register-ctx:${id}`),
        unregisterVoiceCallerContext: (id) => events.push(`unregister-ctx:${id}`),
      },
    });

    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "req-voice-1");

    expect(reloadOptions).toEqual([{ requireVoiceSpeak: true }]);
    expect(events).toEqual([
      `register-speak:${VOICE_AGENT_ID}`,
      `register-ctx:${VOICE_AGENT_ID}`,
      `unregister-speak:${VOICE_AGENT_ID}`,
      `unregister-ctx:${VOICE_AGENT_ID}`,
    ]);
    expect(voiceSession.isActiveForAgent(VOICE_AGENT_ID)).toBe(false);
    expect(host.emitted).toContainEqual({
      type: "set_voice_mode_response",
      payload: {
        requestId: "req-voice-1",
        enabled: false,
        agentId: null,
        accepted: false,
        error:
          "Voice mode is unavailable for provider 'pi': the session does not expose Paseo's 'speak' tool",
      },
    });
  });

  test("unregisters voice bridge before reloading when disabling voice mode", async () => {
    const order: string[] = [];
    const host = createFakeHost();
    host.reloadAgentSession = async (agentId) => {
      order.push(`reload:${agentId}`);
      return { id: agentId } as unknown as ManagedAgent;
    };
    const voiceSession = new VoiceSession({
      host,
      logger: pino({ level: "silent" }),
      sessionId: "voice-disable-order-test",
      sttLanguage: "en",
      tts: null,
      stt: { id: "local", createSession: vi.fn(() => new FakeVoiceSttSession()) },
      voice: {
        turnDetection: {
          id: "local",
          createSession: vi.fn(() => new FakeVoiceTurnDetectionSession()),
        },
      },
      voiceBridge: {
        registerVoiceSpeakHandler: () => order.push("register-speak"),
        unregisterVoiceSpeakHandler: () => order.push("unregister-speak"),
        registerVoiceCallerContext: () => order.push("register-ctx"),
        unregisterVoiceCallerContext: () => order.push("unregister-ctx"),
      },
    });

    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "req-on");
    order.length = 0;

    await voiceSession.handleSetVoiceMode(false, VOICE_AGENT_ID, "req-off");

    expect(order).toEqual(["unregister-speak", "unregister-ctx", `reload:${VOICE_AGENT_ID}`]);
  });
});
