import { beforeEach, describe, expect, it, vi } from "vitest";
import pino from "pino";

import type { PaseoSpeechConfig } from "../bootstrap.js";
import type { LocalSpeechModelId } from "./providers/local/models.js";
import type { InitializedLocalSpeech } from "./providers/local/runtime.js";
import type { SpeechToTextProvider, TextToSpeechProvider } from "./speech-provider.js";
import type { TurnDetectionProvider } from "./turn-detection-provider.js";
import { createSpeechService, LocalSpeechModelInUseError } from "./speech-runtime.js";

const {
  ensureSherpaOnnxModelMock,
  initializeLocalSpeechServicesMock,
  ensureLocalSpeechModelsMock,
  statMock,
  listLocalSpeechModelsMock,
} = vi.hoisted(() => ({
  ensureSherpaOnnxModelMock: vi.fn(async (_options: { signal?: AbortSignal }) => ""),
  ensureLocalSpeechModelsMock: vi.fn<(args: { signal?: AbortSignal }) => Promise<unknown>>(
    async () => ({}),
  ),
  initializeLocalSpeechServicesMock: vi.fn<(args: unknown) => Promise<InitializedLocalSpeech>>(),
  statMock:
    vi.fn<() => Promise<{ isFile: () => boolean; isDirectory: () => boolean; size: number }>>(),
  listLocalSpeechModelsMock:
    vi.fn<() => { id: "parakeet-tdt-0.6b-v2-int8"; requiredFiles: string[] }[]>(),
}));

vi.mock("node:fs/promises", () => ({ stat: statMock }));

vi.mock("./providers/local/runtime.js", () => ({
  initializeLocalSpeechServices: initializeLocalSpeechServicesMock,
}));

vi.mock("./providers/openai/runtime.js", () => ({
  getOpenAiSpeechAvailability: () => ({ configured: false }),
  initializeOpenAiSpeechServices: (args: {
    existing: {
      turnDetectionService: TurnDetectionProvider | null;
      sttService: SpeechToTextProvider | null;
      ttsService: TextToSpeechProvider | null;
      dictationSttService: SpeechToTextProvider | null;
    };
  }) => ({
    turnDetectionService: args.existing.turnDetectionService,
    sttService: args.existing.sttService,
    ttsService: args.existing.ttsService,
    dictationSttService: args.existing.dictationSttService,
  }),
  validateOpenAiCredentialRequirements: () => {},
}));

vi.mock("./providers/local/sherpa/model-downloader.js", () => ({
  ensureSherpaOnnxModel: ensureSherpaOnnxModelMock,
  isSherpaOnnxModelInstalled: vi.fn(async () => false),
  deleteSherpaOnnxModel: vi.fn(async () => {}),
}));

vi.mock("./providers/local/models.js", () => ({
  ensureLocalSpeechModels: ensureLocalSpeechModelsMock,
  getLocalSpeechModelDir: vi.fn(() => ""),
  listLocalSpeechModels: listLocalSpeechModelsMock,
}));

function createStubStt(id: string): SpeechToTextProvider {
  return {
    id,
    createSession: vi.fn(() => {
      throw new Error("not used in this test");
    }),
  };
}

function createStubTts(id: string): TextToSpeechProvider & { id: string } {
  return {
    id,
    synthesizeSpeech: vi.fn(async () => {
      throw new Error("not used in this test");
    }),
  };
}

function createStubTurnDetection(id: string): TurnDetectionProvider {
  return {
    id,
    createSession: vi.fn(() => {
      throw new Error("not used in this test");
    }),
  };
}

function rejectWhenAborted(signal?: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

function createSpeechConfig(providers: PaseoSpeechConfig["providers"]): PaseoSpeechConfig {
  return {
    providers,
    localModelsDir: "/tmp/missing-local-speech-models",
    sttLanguages: {
      dictation: "en",
      voice: "en",
    },
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function startHeldMonitor(
  cleanup: () => void | Promise<void> = () => {},
  holdDownload = false,
) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const entered = deferred();
  const release = deferred();
  const downloadRelease = deferred();
  const laterEntered = deferred();
  const laterRelease = deferred();
  const observations: { event: string; hr: string }[] = [];
  const observe = (event: string) =>
    observations.push({ event, hr: process.hrtime.bigint().toString() });
  let present = false;
  let hold = false;
  let holdGate = release;
  let holdEntered = entered;
  listLocalSpeechModelsMock.mockReturnValue([
    { id: "parakeet-tdt-0.6b-v2-int8", requiredFiles: ["model.onnx"] },
  ]);
  statMock.mockImplementation(async () => {
    if (hold) {
      const gate = holdGate;
      observe("stat-entered");
      holdEntered.resolve();
      await gate.promise;
      observe("stat-finished");
    }
    if (!present) throw new Error("controlled missing model");
    return { isFile: () => true, isDirectory: () => false, size: 1 };
  });
  if (holdDownload) {
    ensureLocalSpeechModelsMock.mockReturnValue(downloadRelease.promise);
  } else {
    ensureLocalSpeechModelsMock.mockRejectedValue(new Error("controlled offline download failure"));
  }
  const tts = createStubTts("monitor-local");
  const stt = createStubStt("monitor-local");
  const detector = createStubTurnDetection("monitor-local");
  initializeLocalSpeechServicesMock.mockResolvedValue({
    turnDetectionService: detector,
    sttService: stt,
    ttsService: tts,
    dictationSttService: stt,
    localVoiceTtsProvider: tts,
    localModelConfig: {
      modelsDir: "/nonexistent-b14-offline-monitor",
      defaultModelIds: ["parakeet-tdt-0.6b-v2-int8"],
    },
    availability: { configured: true, modelsDir: "/nonexistent-b14-offline-monitor" },
    cleanup,
  });
  const runtime = createSpeechService({ logger: pino({ level: "silent" }) });
  const listener = vi.fn();
  runtime.onReadinessChange(listener);
  runtime.start();
  try {
    await runtime.ready;
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (holdDownload) {
      expect(runtime.getReadiness().download.inProgress).toBe(true);
    } else {
      expect(runtime.getReadiness().voiceFeature.reasonCode).toBe("model_download_failed");
    }
    expect(ensureLocalSpeechModelsMock).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(1);
    present = true;
    hold = true;
    vi.advanceTimersByTime(3000);
    await entered.promise;
    const finishDownload = async () => {
      hold = false;
      downloadRelease.resolve();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(runtime.getReadiness().download.inProgress).toBe(false);
      expect(vi.getTimerCount()).toBe(1);
      holdGate = laterRelease;
      holdEntered = laterEntered;
      hold = true;
    };
    return {
      runtime,
      listener,
      release,
      observations,
      observe,
      tts,
      stt,
      detector,
      finishDownload,
      laterEntered,
      laterRelease,
    };
  } catch (error) {
    downloadRelease.resolve();
    laterRelease.resolve();
    release.resolve();
    await runtime.stop();
    vi.useRealTimers();
    throw error;
  }
}

describe("createSpeechService readiness", () => {
  beforeEach(() => {
    ensureSherpaOnnxModelMock.mockReset();
    ensureSherpaOnnxModelMock.mockResolvedValue("");
    initializeLocalSpeechServicesMock.mockReset();
    statMock.mockReset();
    listLocalSpeechModelsMock.mockReset();
    listLocalSpeechModelsMock.mockReturnValue([]);
  });

  it("B14 monitor stop joins every tick admitted across download completion", async () => {
    const f = await startHeldMonitor(() => {}, true);
    let stopping: Promise<void> | undefined;
    let observed: Promise<void> | undefined;
    let settled = false;
    try {
      await f.finishDownload();
      vi.advanceTimersByTime(3000);
      await f.laterEntered.promise;
      expect(statMock).toHaveBeenCalledTimes(5);
      stopping = f.runtime.stop();
      expect(f.runtime.stop()).toBe(stopping);
      observed = stopping.then(() => {
        settled = true;
        f.observe("stop-settled");
        return undefined;
      });
      const publications = f.listener.mock.calls.length;
      f.laterRelease.resolve();
      await new Promise<void>((resolve) => setImmediate(resolve));
      console.log(
        JSON.stringify({
          monitorCase: "overlap-before-teardown",
          settled,
          observations: f.observations,
        }),
      );
      expect(settled).toBe(false);
      f.release.resolve();
      await observed;
      expect(settled).toBe(true);
      expect(f.listener).toHaveBeenCalledTimes(publications);
      expect(initializeLocalSpeechServicesMock).toHaveBeenCalledTimes(2);
      expect(ensureLocalSpeechModelsMock).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
      console.log(
        JSON.stringify({
          monitorCase: "overlap-joined-before-teardown",
          observations: f.observations,
        }),
      );
    } finally {
      f.laterRelease.resolve();
      f.release.resolve();
      await Promise.allSettled([stopping, observed, f.runtime.stop()]);
      vi.useRealTimers();
    }
  });

  it("B14 monitor stop joins held stat and concurrent callers before settling", async () => {
    const cleanup = vi.fn();
    const f = await startHeldMonitor(cleanup);
    let settled = false;
    const first = f.runtime.stop();
    const second = f.runtime.stop();
    const observed = first.then(() => {
      settled = true;
      f.observe("stop-settled");
      return undefined;
    });
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      f.observe("pending-assertion");
      console.log(
        JSON.stringify({
          monitorCase: "join-before-teardown",
          settled,
          observations: f.observations,
        }),
      );
      expect(first).toBe(second);
      expect(settled).toBe(false);
      expect(cleanup).toHaveBeenCalledOnce();
      const publications = f.listener.mock.calls.length;
      f.release.resolve();
      await observed;
      expect(f.observations.map((x) => x.event).indexOf("stat-finished")).toBeLessThan(
        f.observations.map((x) => x.event).indexOf("stop-settled"),
      );
      expect(f.listener).toHaveBeenCalledTimes(publications);
      expect(vi.getTimerCount()).toBe(0);
      console.log(
        JSON.stringify({ monitorCase: "joined-before-teardown", observations: f.observations }),
      );
    } finally {
      f.release.resolve();
      await Promise.allSettled([first, second, observed]);
      vi.useRealTimers();
    }
  });

  it("B14 monitor stop fences late readiness and new work after held stat release", async () => {
    const f = await startHeldMonitor();
    const stopping = f.runtime.stop();
    try {
      const publications = f.listener.mock.calls.length;
      f.observe("stat-released");
      f.release.resolve();
      await stopping;
      await new Promise<void>((resolve) => setImmediate(resolve));
      console.log(
        JSON.stringify({
          monitorCase: "publication-before-teardown",
          latePublications: f.listener.mock.calls.length - publications,
          observations: f.observations,
        }),
      );
      expect(f.listener).toHaveBeenCalledTimes(publications);
      f.runtime.start();
      vi.advanceTimersByTime(9000);
      expect(initializeLocalSpeechServicesMock).toHaveBeenCalledOnce();
      expect(ensureLocalSpeechModelsMock).toHaveBeenCalledOnce();
      expect(statMock).toHaveBeenCalledTimes(3);
      expect(vi.getTimerCount()).toBe(0);
      expect(f.runtime.resolveTts()).toBeNull();
      expect(f.runtime.resolveStt()).toBeNull();
      expect(f.runtime.resolveDictationStt()).toBeNull();
      expect(f.runtime.resolveTurnDetection()).toBeNull();
      expect(f.tts.synthesizeSpeech).not.toHaveBeenCalled();
      expect(f.stt.createSession).not.toHaveBeenCalled();
      expect(f.detector.createSession).not.toHaveBeenCalled();
    } finally {
      f.release.resolve();
      await stopping;
      vi.useRealTimers();
    }
  });

  it("B14 monitor stop joins held stat after asynchronous cleanup failure and preserves retry", async () => {
    const failure = new Error("monitor owner cleanup failure");
    const cleanupEntered = deferred();
    const cleanupRelease = deferred();
    const cleanup = vi.fn<() => Promise<void>>(async () => {
      cleanupEntered.resolve();
      await cleanupRelease.promise;
      throw failure;
    });
    const f = await startHeldMonitor(cleanup);
    let settled = false;
    const first = f.runtime.stop();
    const second = f.runtime.stop();
    const observed = first.catch((error: unknown) => {
      settled = true;
      f.observe("stop-rejected");
      return error;
    });
    const secondObserved = second.catch((error: unknown) => error);
    try {
      await cleanupEntered.promise;
      expect(first).toBe(second);
      expect(settled).toBe(false);
      cleanupRelease.resolve();
      await new Promise<void>((resolve) => setImmediate(resolve));
      console.log(
        JSON.stringify({
          monitorCase: "cleanup-error-before-teardown",
          settled,
          observations: f.observations,
        }),
      );
      expect(settled).toBe(false);
      expect(f.runtime.resolveTts()).toBeNull();
      const publications = f.listener.mock.calls.length;
      f.release.resolve();
      expect(await observed).toBe(failure);
      expect(await secondObserved).toBe(failure);
      expect(f.observations.map((x) => x.event).indexOf("stat-finished")).toBeLessThan(
        f.observations.map((x) => x.event).indexOf("stop-rejected"),
      );
      expect(f.listener).toHaveBeenCalledTimes(publications);
      cleanup.mockResolvedValueOnce(undefined);
      const retry = f.runtime.stop();
      expect(retry).not.toBe(first);
      await retry;
      expect(cleanup).toHaveBeenCalledTimes(2);
      expect(initializeLocalSpeechServicesMock).toHaveBeenCalledOnce();
      expect(ensureLocalSpeechModelsMock).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
      console.log(
        JSON.stringify({
          monitorCase: "error-joined-before-teardown",
          originalErrorPreserved: true,
          observations: f.observations,
        }),
      );
    } finally {
      cleanupRelease.resolve();
      f.release.resolve();
      await Promise.allSettled([first, second, observed, secondObserved]);
      vi.useRealTimers();
    }
  });

  it("B14 monitor publishes normal readiness when the service has not stopped", async () => {
    const f = await startHeldMonitor();
    try {
      const publications = f.listener.mock.calls.length;
      f.release.resolve();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(f.listener).toHaveBeenCalledTimes(publications + 1);
      expect(f.runtime.getReadiness().voiceFeature.reasonCode).toBe("ready");
      expect(f.runtime.getReadiness().realtimeVoice.available).toBe(true);
      expect(f.runtime.getReadiness().dictation.available).toBe(true);
      expect(f.runtime.resolveTts()).toBe(f.tts);
      expect(initializeLocalSpeechServicesMock).toHaveBeenCalledOnce();
      expect(ensureLocalSpeechModelsMock).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(1);
    } finally {
      f.release.resolve();
      await f.runtime.stop();
      vi.useRealTimers();
    }
  });

  it("B14 stop joins concurrent cleanup failure and download finally before propagating the original error", async () => {
    const failure = new Error("local cleanup failure");
    const cleanupEntered = deferred();
    const cleanupRelease = deferred();
    const downloadFinallyEntered = deferred();
    const downloadFinallyRelease = deferred();
    let downloadJoined = false;
    let signal: AbortSignal | undefined;
    ensureLocalSpeechModelsMock.mockImplementation(async (args: { signal?: AbortSignal }) => {
      signal = args.signal;
      try {
        await rejectWhenAborted(signal);
      } finally {
        downloadFinallyEntered.resolve();
        await downloadFinallyRelease.promise;
        downloadJoined = true;
      }
    });
    const tts = createStubTts("owned-local");
    const stt = createStubStt("owned-local");
    const detector = createStubTurnDetection("owned-local");
    const cleanup = vi.fn(async () => {
      cleanupEntered.resolve();
      await cleanupRelease.promise;
      throw failure;
    });
    initializeLocalSpeechServicesMock.mockResolvedValue({
      turnDetectionService: detector,
      sttService: stt,
      ttsService: tts,
      dictationSttService: null,
      localVoiceTtsProvider: tts,
      localModelConfig: {
        modelsDir: "/nonexistent-b14-owned-download",
        defaultModelIds: ["parakeet-tdt-0.6b-v2-int8"],
      },
      availability: { configured: true, modelsDir: "/nonexistent-b14-owned-download" },
      cleanup,
    });
    const runtime = createSpeechService({ logger: pino({ level: "silent" }) });
    runtime.start();
    await runtime.ready;
    let settled = false;
    const first = runtime.stop();
    const second = runtime.stop();
    const observed = first.then(
      () => {
        settled = true;
        return undefined;
      },
      (error: unknown) => {
        settled = true;
        return error;
      },
    );
    const secondObserved = second.catch((error: unknown) => error);
    try {
      await Promise.all([cleanupEntered.promise, downloadFinallyEntered.promise]);
      expect(first).toBe(second);
      expect(cleanup).toHaveBeenCalledOnce();
      cleanupRelease.resolve();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(signal?.aborted).toBe(true);
      expect(settled).toBe(false);
      expect(downloadJoined).toBe(false);
      expect(runtime.resolveTts()).toBeNull();
      expect(runtime.resolveStt()).toBeNull();
      expect(runtime.resolveTurnDetection()).toBeNull();
      downloadFinallyRelease.resolve();
      expect(await observed).toBe(failure);
      expect(await secondObserved).toBe(failure);
      expect(downloadJoined).toBe(true);
      runtime.start();
      expect(initializeLocalSpeechServicesMock).toHaveBeenCalledOnce();
      expect(tts.synthesizeSpeech).not.toHaveBeenCalled();
      expect(stt.createSession).not.toHaveBeenCalled();
      expect(detector.createSession).not.toHaveBeenCalled();
    } finally {
      cleanupRelease.resolve();
      downloadFinallyRelease.resolve();
      await Promise.allSettled([first, second, observed, secondObserved]);
    }
  });

  it("B14 stop preserves held initialization cleanup failure without publishing late providers", async () => {
    let initialize!: (value: InitializedLocalSpeech) => void;
    initializeLocalSpeechServicesMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          initialize = resolve;
        }),
    );
    const release = deferred();
    const entered = deferred();
    const failure = new Error("late initializer cleanup failure");
    const cleanup = vi.fn(async () => {
      entered.resolve();
      await release.promise;
      throw failure;
    });
    const runtime = createSpeechService({ logger: pino({ level: "silent" }) });
    runtime.start();
    const ready = runtime.ready.catch((error: unknown) => error);
    let settled = false;
    const stopping = runtime.stop().catch((error: unknown) => {
      settled = true;
      return error;
    });
    const again = runtime.stop().catch((error: unknown) => error);
    const tts = createStubTts("late");
    initialize({
      turnDetectionService: null,
      sttService: null,
      ttsService: tts,
      dictationSttService: null,
      localVoiceTtsProvider: tts,
      localModelConfig: null,
      availability: { configured: false, modelsDir: null },
      cleanup,
    });
    try {
      await entered.promise;
      expect(settled).toBe(false);
      expect(runtime.resolveTts()).toBeNull();
      release.resolve();
      expect(await stopping).toBe(failure);
      expect(await again).toBe(failure);
      expect(await ready).toBe(failure);
      expect(cleanup).toHaveBeenCalledOnce();
      expect(runtime.resolveTts()).toBeNull();
      runtime.start();
      expect(initializeLocalSpeechServicesMock).toHaveBeenCalledOnce();
      expect(tts.synthesizeSpeech).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      await Promise.allSettled([stopping, again, ready]);
    }
  });

  it("joins initialization and asynchronous cleanup during stop without late ready providers", async () => {
    let initialize!: (value: InitializedLocalSpeech) => void;
    let release!: () => void;
    initializeLocalSpeechServicesMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          initialize = resolve;
        }),
    );
    const cleanup = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const runtime = createSpeechService({ logger: pino({ level: "silent" }) });
    runtime.start();
    let stopped = false;
    const stopping = runtime.stop().then(() => {
      stopped = true;
      return undefined;
    });
    await Promise.resolve();
    const stoppedBeforeInit = stopped;
    initialize({
      turnDetectionService: null,
      sttService: null,
      ttsService: createStubTts("late"),
      dictationSttService: null,
      localVoiceTtsProvider: null,
      localModelConfig: null,
      availability: { configured: false, modelsDir: null },
      cleanup,
    });
    try {
      await vi.waitFor(() => expect(cleanup).toHaveBeenCalledOnce());
      expect(stoppedBeforeInit).toBe(false);
      expect(stopped).toBe(false);
      expect(runtime.resolveTts()).toBeNull();
    } finally {
      release?.();
      await stopping;
      await runtime.ready;
    }
    expect(stopped).toBe(true);
    runtime.start();
    expect(initializeLocalSpeechServicesMock).toHaveBeenCalledOnce();
    expect(runtime.resolveTts()).toBeNull();
  });

  it("keeps voice feature available when only dictation is enabled and ready", async () => {
    const dictationStt = createStubStt("dictation-local");

    initializeLocalSpeechServicesMock.mockResolvedValue({
      turnDetectionService: null,
      sttService: null,
      ttsService: null,
      dictationSttService: dictationStt,
      localVoiceTtsProvider: null,
      localModelConfig: null,
      availability: {
        configured: false,
        modelsDir: null,
      },
      cleanup: () => {},
    });

    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: createSpeechConfig({
        dictationStt: { provider: "local", enabled: true, explicit: true },
        voiceTurnDetection: { provider: "local", enabled: false, explicit: true },
        voiceStt: { provider: "local", enabled: false, explicit: true },
        voiceTts: { provider: "local", enabled: false, explicit: true },
      }),
    });
    runtime.start();
    await runtime.ready;

    const readiness = runtime.getReadiness();
    expect(readiness.dictation.available).toBe(true);
    expect(readiness.realtimeVoice.reasonCode).toBe("disabled");
    expect(readiness.voiceFeature.available).toBe(true);
    expect(readiness.voiceFeature.reasonCode).toBe("ready");

    await runtime.stop();
  });

  it("keeps voice feature available when only realtime voice is enabled and ready", async () => {
    const voiceStt = createStubStt("voice-local");
    const voiceTts = createStubTts("tts-local");
    const turnDetection = createStubTurnDetection("turn-local");

    initializeLocalSpeechServicesMock.mockResolvedValue({
      turnDetectionService: turnDetection,
      sttService: voiceStt,
      ttsService: voiceTts,
      dictationSttService: null,
      localVoiceTtsProvider: voiceTts,
      localModelConfig: null,
      availability: {
        configured: false,
        modelsDir: null,
      },
      cleanup: () => {},
    });

    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: createSpeechConfig({
        dictationStt: { provider: "local", enabled: false, explicit: true },
        voiceTurnDetection: { provider: "local", enabled: true, explicit: true },
        voiceStt: { provider: "local", enabled: true, explicit: true },
        voiceTts: { provider: "local", enabled: true, explicit: true },
      }),
    });
    runtime.start();
    await runtime.ready;

    const readiness = runtime.getReadiness();
    expect(readiness.realtimeVoice.available).toBe(true);
    expect(readiness.dictation.reasonCode).toBe("disabled");
    expect(readiness.voiceFeature.available).toBe(true);
    expect(readiness.voiceFeature.reasonCode).toBe("ready");

    await runtime.stop();
  });

  it("aborts and joins an in-flight model download when stopped", async () => {
    let downloadSignal: AbortSignal | undefined;
    ensureSherpaOnnxModelMock.mockImplementation(({ signal }: { signal?: AbortSignal }) => {
      downloadSignal = signal;
      return rejectWhenAborted(signal);
    });
    initializeLocalSpeechServicesMock.mockResolvedValue({
      turnDetectionService: null,
      sttService: null,
      ttsService: null,
      dictationSttService: null,
      localVoiceTtsProvider: null,
      localModelConfig: {
        modelsDir: "/tmp/missing-local-speech-models",
        defaultModelIds: ["parakeet-tdt-0.6b-v2-int8"],
      },
      availability: {
        configured: true,
        modelsDir: "/tmp/missing-local-speech-models",
      },
      cleanup: () => {},
    });

    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: createSpeechConfig({
        dictationStt: { provider: "local", enabled: true, explicit: true },
        voiceTurnDetection: { provider: "local", enabled: false, explicit: true },
        voiceStt: { provider: "local", enabled: false, explicit: true },
        voiceTts: { provider: "local", enabled: false, explicit: true },
      }),
    });
    runtime.start();
    await runtime.ready;
    expect(ensureSherpaOnnxModelMock).toHaveBeenCalledOnce();

    await runtime.stop();

    expect(downloadSignal?.aborted).toBe(true);
  });
});

describe("createSpeechService settings changes", () => {
  const dictationOnly = createSpeechConfig({
    dictationStt: { provider: "local", enabled: true, explicit: true },
    voiceTurnDetection: { provider: "local", enabled: false, explicit: true },
    voiceStt: { provider: "local", enabled: false, explicit: true },
    voiceTts: { provider: "local", enabled: false, explicit: true },
  });
  const nothingEnabled = createSpeechConfig({
    dictationStt: { provider: "local", enabled: false, explicit: true },
    voiceTurnDetection: { provider: "local", enabled: false, explicit: true },
    voiceStt: { provider: "local", enabled: false, explicit: true },
    voiceTts: { provider: "local", enabled: false, explicit: true },
  });

  function localSpeech(input: {
    dictationStt: SpeechToTextProvider | null;
    defaultModelIds: LocalSpeechModelId[];
  }): InitializedLocalSpeech {
    return {
      turnDetectionService: null,
      sttService: null,
      ttsService: null,
      dictationSttService: input.dictationStt,
      localVoiceTtsProvider: null,
      localModelConfig: {
        modelsDir: "/tmp/missing-local-speech-models",
        defaultModelIds: input.defaultModelIds,
      },
      availability: { configured: true, modelsDir: "/tmp/missing-local-speech-models" },
      cleanup: () => {},
    };
  }

  beforeEach(() => {
    ensureSherpaOnnxModelMock.mockReset();
    ensureSherpaOnnxModelMock.mockResolvedValue("");
    initializeLocalSpeechServicesMock.mockReset();
  });

  it("applies new providers without a restart", async () => {
    initializeLocalSpeechServicesMock.mockResolvedValue(
      localSpeech({ dictationStt: createStubStt("dictation-local"), defaultModelIds: [] }),
    );
    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: dictationOnly,
    });
    runtime.start();
    await runtime.ready;
    expect(runtime.getReadiness().dictation.available).toBe(true);

    const disabled = new Promise<void>((resolve) => {
      runtime.onReadinessChange((snapshot) => {
        if (snapshot.dictation.reasonCode === "disabled") resolve();
      });
    });
    initializeLocalSpeechServicesMock.mockResolvedValue(
      localSpeech({ dictationStt: null, defaultModelIds: [] }),
    );
    runtime.reconfigure({ speechConfig: nothingEnabled });
    await disabled;

    expect(runtime.resolveDictationStt()).toBeNull();
    await runtime.stop();
  });

  it("refuses to delete a model an enabled feature uses", async () => {
    initializeLocalSpeechServicesMock.mockResolvedValue(
      localSpeech({
        dictationStt: createStubStt("dictation-local"),
        defaultModelIds: ["parakeet-tdt-0.6b-v2-int8"],
      }),
    );
    ensureSherpaOnnxModelMock.mockImplementation(({ signal }) => rejectWhenAborted(signal));
    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: dictationOnly,
    });
    runtime.start();
    await runtime.ready;

    const models = await runtime.listLocalModels();
    expect(models.filter((model) => model.inUse).map((model) => model.spec.id)).toEqual([
      "parakeet-tdt-0.6b-v2-int8",
    ]);
    await expect(runtime.deleteLocalModel("parakeet-tdt-0.6b-v2-int8")).rejects.toBeInstanceOf(
      LocalSpeechModelInUseError,
    );
    await expect(runtime.deleteLocalModel("kokoro-int8-en-v0_19")).resolves.toBeUndefined();

    await runtime.stop();
  });
});
