import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import * as childProcess from "node:child_process";
import { getEventListeners } from "node:events";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parsePcm16MonoWav } from "../../speech/audio.js";
import {
  LarkVoiceSummaryService,
  normalizeAudioFormat,
  wrapPcm16MonoWav,
  type LarkVoiceSummaryBinding,
  type LarkVoiceSummaryJob,
  type LarkVoiceSynthesis,
} from "./lark-voice-summary-service.js";

const directories: string[] = [];
const { fixturePids, fixtureChildEvents } = vi.hoisted(() => ({
  fixturePids: [] as number[],
  fixtureChildEvents: [] as Record<string, unknown>[],
}));
vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof childProcess>();
  return {
    ...original,
    spawn: (...args: Parameters<typeof original.spawn>) => {
      const child = original.spawn(...args);
      if (child.pid) fixturePids.push(child.pid);
      const record = (event: string, facts: Record<string, unknown> = {}) => {
        fixtureChildEvents.push({
          event,
          pid: child.pid,
          hr: process.hrtime.bigint().toString(),
          ...facts,
        });
      };
      record("spawn", { argv: args, cwd: process.cwd() });
      child.on("exit", (code, signal) => record("exit", { code, signal }));
      child.on("close", (code, signal) => record("close", { code, signal }));
      for (const [name, stream] of [
        ["stdout", child.stdout],
        ["stderr", child.stderr],
      ] as const) {
        stream?.on("data", (chunk: Buffer) =>
          record(`${name}-bytes`, {
            bytes: chunk.length,
            sha256: createHash("sha256").update(chunk).digest("hex"),
            base64: chunk.toString("base64"),
          }),
        );
        stream?.on("end", () => record(`${name}-end`));
        stream?.on("close", () => record(`${name}-close`));
      }
      return child;
    },
  };
});
beforeEach(() => {
  vi.spyOn(globalThis, "setTimeout");
  vi.spyOn(globalThis, "clearTimeout");
});
afterAll(() => console.log(JSON.stringify({ fixtureWorkerPid: process.pid, fixtureChildEvents })));
afterEach(() => {
  const scheduled = vi.mocked(globalThis.setTimeout);
  const cleared = vi.mocked(globalThis.clearTimeout);
  let jobTimers = 0;
  for (const [index, args] of scheduled.mock.calls.entries()) {
    if (args[1] === 60_000 || args[1] === 90017 || args[1] === 100) {
      expect(cleared).toHaveBeenCalledWith(scheduled.mock.results[index].value);
      jobTimers++;
    }
  }
  console.log(JSON.stringify({ jobTimers, unclearedJobTimers: 0 }));
  for (const pid of fixturePids.splice(0)) {
    let code: string | undefined;
    try {
      process.kill(pid, 0);
    } catch (error) {
      code = (error as NodeJS.ErrnoException).code;
    }
    console.log(JSON.stringify({ fixturePid: pid, exitProof: code ?? "LIVE" }));
    expect(code).toBe("ESRCH");
  }
  vi.restoreAllMocks();
  directories.splice(0).forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
    console.log(
      JSON.stringify({
        fixtureDirectoryRemoved: dir,
        remaining: readdirSync(path.dirname(dir)).includes(path.basename(dir)),
        hr: process.hrtime.bigint().toString(),
      }),
    );
  });
});
function servicePaths(tmpRoot = tmpdir()) {
  const dir = mkdtempSync(path.join(tmpRoot, "lark-voice-test-"));
  directories.push(dir);
  return { filePath: path.join(dir, "voice.json"), tmpRoot: dir };
}

function bindingOf(actionId: string, summaryText = "已为您总结本条回答"): LarkVoiceSummaryBinding {
  return {
    actionId,
    answerId: "answer-1",
    operator: { principal: "union:u1", unionId: "u1", openId: null },
    revision: 1,
    summaryText,
  };
}
function synth(format: string, bytes: Buffer): LarkVoiceSynthesis {
  return { stream: Readable.from([bytes]), format };
}
function pcmTone(): Buffer {
  const pcm = Buffer.alloc(4800);
  for (let n = 0; n < 2400; n++)
    pcm.writeInt16LE(Math.round(8000 * Math.sin((n * Math.PI) / 30)), n * 2);
  return pcm;
}

describe("B14 SPEC-01 reentrant notification", () => {
  it.each(["cancel", "stop"] as const)(
    "does not enter synthesis after a synthesizing observer requests %s",
    async (operation) => {
      const paths = servicePaths();
      const service = new LarkVoiceSummaryService(paths);
      let signal!: AbortSignal;
      let stopping: Promise<void> | undefined;
      const observed: LarkVoiceSummaryJob[] = [];
      const synthesize = vi.fn(async () => synth("pcm;rate=24000", pcmTone()));
      const upload = vi.fn(async () => "om");
      const input = {
        binding: bindingOf(`reentrant-synthesis-${operation}`),
        prepare: async (_binding: LarkVoiceSummaryBinding, received: AbortSignal) => {
          signal = received;
          return "prepared";
        },
        synthesize,
        upload,
      };
      service.onChanged((job) => {
        if (job.status !== "synthesizing") return;
        observed.push(JSON.parse(readFileSync(paths.filePath, "utf8")).jobs[0]);
        console.log(
          JSON.stringify({
            boundary: job.actionId,
            ledgerBase64: readFileSync(paths.filePath).toString("base64"),
            hr: process.hrtime.bigint().toString(),
          }),
        );
        if (operation === "cancel") service.cancel(job.actionId);
        else stopping = service.stop();
      });
      const job = await service.start(input);
      if (operation === "cancel") expect(await service.start(input)).toEqual(job);
      const stop = service.stop();
      await stop;
      expect(service.stop()).toBe(stop);
      if (operation === "stop") expect(stopping).toBe(stop);
      expect(observed).toHaveLength(1);
      expect(observed[0].status).toBe("synthesizing");
      expect(signal.aborted).toBe(true);
      expect(job.status).toBe("cancelled");
      expect(job.replyTarget).toBeNull();
      expect(job.audioBytes).toBeNull();
      expect(JSON.parse(readFileSync(paths.filePath, "utf8")).jobs).toEqual([job]);
      expect(statSync(paths.filePath).mode & 0o777).toBe(0o600);
      expect(readdirSync(paths.tmpRoot)).toEqual(["voice.json"]);
      expect(getEventListeners(signal, "abort")).toHaveLength(0);
      const restarted = new LarkVoiceSummaryService(paths);
      expect(await restarted.start(input)).toEqual(job);
      expect(await restarted.start(input)).toEqual(job);
      await restarted.stop();
      console.log(
        JSON.stringify({
          reentrant: input.binding.actionId,
          ledgerBase64: readFileSync(paths.filePath).toString("base64"),
          terminal: job.status,
          synthesisEntries: synthesize.mock.calls.length,
          uploadEntries: upload.mock.calls.length,
          stopSettled: true,
          ledgerMode: statSync(paths.filePath).mode & 0o777,
          tmpEntries: readdirSync(paths.tmpRoot),
          abortListeners: getEventListeners(signal, "abort").length,
          hr: process.hrtime.bigint().toString(),
        }),
      );
      expect(synthesize).not.toHaveBeenCalled();
      expect(upload).not.toHaveBeenCalled();
    },
  );

  it.each(["cancel", "stop"] as const)(
    "pins unknown without entering upload after an unknown observer requests %s",
    async (operation) => {
      const paths = servicePaths();
      const service = new LarkVoiceSummaryService(paths);
      const stream = Readable.from([pcmTone()]);
      let signal!: AbortSignal;
      let stopping: Promise<void> | undefined;
      const observed: LarkVoiceSummaryJob[] = [];
      const resources: {
        directoryMode: number;
        leaseMode: number;
        audioMode: number;
        pcm: Buffer;
      }[] = [];
      const synthesize = vi.fn(async (_text: string, received: AbortSignal) => {
        signal = received;
        return { stream, format: "pcm;rate=24000" };
      });
      const upload = vi.fn(async () => {
        throw new Error("No remote fixture receipt");
      });
      const input = { binding: bindingOf(`reentrant-upload-${operation}`), synthesize, upload };
      service.onChanged((job) => {
        if (job.status !== "unknown") return;
        observed.push(JSON.parse(readFileSync(paths.filePath, "utf8")).jobs[0]);
        let directory = "";
        for (const name of readdirSync(paths.tmpRoot)) {
          if (name.startsWith("lark-voice-")) directory = path.join(paths.tmpRoot, name);
        }
        resources.push({
          directoryMode: statSync(directory).mode & 0o777,
          leaseMode: statSync(path.join(directory, "lease.json")).mode & 0o777,
          audioMode: statSync(path.join(directory, "audio")).mode & 0o777,
          pcm: parsePcm16MonoWav(readFileSync(path.join(directory, "audio"))).pcm16,
        });
        console.log(
          JSON.stringify({
            boundary: job.actionId,
            ledgerBase64: readFileSync(paths.filePath).toString("base64"),
            audioBase64: readFileSync(path.join(directory, "audio")).toString("base64"),
            leaseBase64: readFileSync(path.join(directory, "lease.json")).toString("base64"),
            hr: process.hrtime.bigint().toString(),
          }),
        );
        if (operation === "cancel") service.cancel(job.actionId);
        else stopping = service.stop();
      });
      const job = await service.start(input);
      if (operation === "cancel") expect(await service.start(input)).toEqual(job);
      const stop = service.stop();
      await stop;
      expect(service.stop()).toBe(stop);
      if (operation === "stop") expect(stopping).toBe(stop);
      expect(observed).toEqual([job]);
      expect(resources).toEqual([
        { directoryMode: 0o700, leaseMode: 0o600, audioMode: 0o600, pcm: pcmTone() },
      ]);
      expect(signal.aborted).toBe(true);
      expect(job.status).toBe("unknown");
      expect(job.replyTarget).toBeNull();
      expect(job.audioFormat).toBe("opus");
      expect(job.audioBytes).toBeGreaterThan(0);
      expect(JSON.parse(readFileSync(paths.filePath, "utf8")).jobs).toEqual([job]);
      expect(statSync(paths.filePath).mode & 0o777).toBe(0o600);
      expect(stream.destroyed).toBe(true);
      expect(stream.closed).toBe(true);
      expect(getEventListeners(signal, "abort")).toHaveLength(0);
      expect(readdirSync(paths.tmpRoot)).toEqual(["voice.json"]);
      const restarted = new LarkVoiceSummaryService(paths);
      expect(await restarted.start(input)).toEqual(job);
      expect(await restarted.start(input)).toEqual(job);
      await restarted.stop();
      console.log(
        JSON.stringify({
          reentrant: input.binding.actionId,
          ledgerBase64: readFileSync(paths.filePath).toString("base64"),
          terminal: job.status,
          synthesisEntries: synthesize.mock.calls.length,
          uploadEntries: upload.mock.calls.length,
          stopSettled: true,
          ledgerMode: statSync(paths.filePath).mode & 0o777,
          tmpEntries: readdirSync(paths.tmpRoot),
          streamDestroyed: stream.destroyed,
          streamClosed: stream.closed,
          abortListeners: getEventListeners(signal, "abort").length,
          hr: process.hrtime.bigint().toString(),
        }),
      );
      expect(synthesize).toHaveBeenCalledOnce();
      expect(upload).not.toHaveBeenCalled();
    },
  );
});

describe("B14 V2 timely preparation", () => {
  it("persists and privately copies the initial authoritative source association across restart", async () => {
    const paths = servicePaths();
    const source = {
      agentId: "agent",
      invocationId: "inv",
      turnId: "turn",
      carrierId: "carrier",
      botId: "bot",
      appId: "app",
      chatId: "chat",
      sourceMessageId: "source",
      answerMessageId: "answer",
    };
    const service = new LarkVoiceSummaryService(paths);
    const input = {
      binding: { ...bindingOf("source-job"), source },
      prepare: async () => null,
      synthesize: async () => null,
      upload: async () => "reply",
    };
    const admission = await service.begin(input);
    expect(admission.binding.source).toEqual(source);
    source.chatId = "mutated";
    admission.binding.source!.agentId = "mutated";
    const completion = await service.start(input);
    expect(completion.binding.source).toMatchObject({ chatId: "chat", agentId: "agent" });
    await service.stop();
    const restarted = new LarkVoiceSummaryService(paths);
    expect(restarted.get("source-job")?.binding.source).toMatchObject({
      chatId: "chat",
      agentId: "agent",
    });
    await restarted.stop();
  });

  it("admits a private queryable job before preparation settles and keeps start completion", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    let finish!: (text: string) => void;
    const prepare = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const synthesize = vi.fn(async () => null);
    const input = { binding: bindingOf("v2-admit"), prepare, synthesize, upload: async () => "om" };
    const admitted = await service.begin(input);
    expect(admitted.status).toBe("summarizing");
    expect(service.get(input.binding.actionId)).toEqual(admitted);
    expect(statSync(paths.filePath).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(paths.filePath, "utf8")).jobs).toEqual([admitted]);
    let completed = false;
    const completion = service.start(input).then((job) => {
      completed = true;
      return job;
    });
    const duplicate = await service.begin({ ...input, binding: bindingOf("v2-admit", "changed") });
    expect(duplicate.binding.summaryText).toBe(input.binding.summaryText);
    expect(prepare).toHaveBeenCalledOnce();
    expect(completed).toBe(false);
    finish("短摘要");
    expect((await completion).status).toBe("unavailable");
    expect(synthesize).toHaveBeenCalledWith("短摘要", expect.any(AbortSignal));
    expect(service.get("v2-admit")?.binding).toEqual(input.binding);
    await service.stop();
  });

  it.each(["cancel", "stop"] as const)(
    "does not synthesize a late prepared result after %s",
    async (operation) => {
      const service = new LarkVoiceSummaryService(servicePaths());
      let finish!: (text: string) => void;
      const prepare = () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        });
      const synthesize = vi.fn(async () => null);
      const input = {
        binding: bindingOf(`v2-${operation}`),
        prepare,
        synthesize,
        upload: async () => "om",
      };
      await service.begin(input);
      const completion = service.start(input);
      if (operation === "cancel") service.cancel(input.binding.actionId);
      else await service.stop();
      expect((await completion).status).toBe("cancelled");
      finish("late");
      await Promise.resolve();
      expect(synthesize).not.toHaveBeenCalled();
      expect(service.get(input.binding.actionId)?.status).toBe("cancelled");
      await service.stop();
      await service.stop();
    },
  );

  it("waits for resource-owning preparation on stop, not just the abort race", async () => {
    const service = new LarkVoiceSummaryService(servicePaths());
    let release!: (text: string) => void;
    const prepare = Object.assign(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
      {
        cancellationSettlesResources: true as const,
      },
    );
    await service.begin({
      binding: bindingOf("v2-owned"),
      prepare,
      synthesize: async () => null,
      upload: async () => "om",
    });
    let stopped = false;
    const stop = service.stop().then(() => {
      stopped = true;
      return undefined;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    expect(service.get("v2-owned")?.status).toBe("cancelled");
    release("late");
    await stop;
    expect(stopped).toBe(true);
  });

  it.each([
    ["blank", async (): Promise<string> => "  ", "failed"],
    ["long", async (): Promise<string> => "x".repeat(5), "failed"],
    [
      "reject",
      async (): Promise<never> => {
        throw new Error("/private/token=secret");
      },
      "failed",
    ],
    ["unsupported", async (): Promise<null> => null, "unavailable"],
  ] as const)(
    "records %s preparation on the fixed job without TTS or raw diagnostics",
    async (name, prepare, status) => {
      const service = new LarkVoiceSummaryService({ ...servicePaths(), maxSummaryChars: 4 });
      const synthesize = vi.fn(async (): Promise<null> => null);
      const input = {
        binding: bindingOf(`v2-${name}`),
        prepare,
        synthesize,
        upload: async () => "om",
      };
      await service.begin(input);
      const job = await service.start(input);
      expect(job.status).toBe(status);
      expect(job.error).not.toContain("secret");
      expect(job.error).not.toContain("/private");
      expect(synthesize).not.toHaveBeenCalled();
      expect((await service.begin(input)).operationId).toBe(job.operationId);
      await service.stop();
    },
  );

  it("persists over-limit original input as failed before invoking preparation", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService({ ...paths, maxOriginalChars: 4 });
    const prepare = vi.fn(async () => "ok");
    const input = {
      binding: bindingOf("v2-input", "12345"),
      prepare,
      synthesize: async () => null,
      upload: async () => "om",
    };
    expect((await service.begin(input)).status).toBe("failed");
    expect((await service.start(input)).status).toBe("failed");
    expect(prepare).not.toHaveBeenCalled();
    expect(JSON.parse(readFileSync(paths.filePath, "utf8")).jobs[0].status).toBe("failed");
    await service.stop();
  });

  it("recovers summarizing as interrupted without replaying preparation", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    const prepare = vi.fn(() => new Promise<string>(() => {}));
    const input = {
      binding: bindingOf("v2-restart"),
      prepare,
      synthesize: async () => null,
      upload: async () => "om",
    };
    await service.begin(input);
    const restarted = new LarkVoiceSummaryService(paths);
    expect(await restarted.begin(input)).toMatchObject({
      status: "failed",
      error: "interrupted before completion",
    });
    expect(prepare).toHaveBeenCalledOnce();
    await service.stop();
    await restarted.stop();
  });

  it("shares the original deadline and signal across preparation and synthesis", async () => {
    const service = new LarkVoiceSummaryService({ ...servicePaths(), deadlineMs: 100 });
    let signal!: AbortSignal;
    const task = service.start({
      binding: bindingOf("v2-deadline"),
      prepare: async (_binding, received) => {
        signal = received;
        return "ok";
      },
      synthesize: async (_text, received) => {
        expect(received).toBe(signal);
        return new Promise<LarkVoiceSynthesis>(() => {});
      },
      upload: async () => "om",
    });
    expect((await task).status).toBe("failed");
    expect(signal.aborted).toBe(true);
    expect(
      vi.mocked(globalThis.setTimeout).mock.calls.filter((args) => args[1] === 100),
    ).toHaveLength(1);
    await service.stop();
  });

  it("publishes changed only after persistence and supports bounded detached lists", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    const observed: string[] = [];
    const unsubscribe = service.onChanged((job) => {
      const jobs: LarkVoiceSummaryJob[] = JSON.parse(readFileSync(paths.filePath, "utf8")).jobs;
      let persisted: LarkVoiceSummaryJob | undefined;
      for (const record of jobs)
        if (record.actionId === job.actionId) {
          persisted = record;
          break;
        }
      expect(persisted).toEqual(job);
      observed.push(job.status);
      job.binding.summaryText = "mutated";
    });
    const input = {
      binding: bindingOf("v2-event"),
      prepare: () => new Promise<string>(() => {}),
      synthesize: async () => null,
      upload: async () => "om",
    };
    await service.begin(input);
    expect(observed).toEqual(["registered", "summarizing"]);
    expect(service.list(1)[0].binding.summaryText).toBe(input.binding.summaryText);
    service.cancel(input.binding.actionId);
    expect(observed).toEqual(["registered", "summarizing", "cancelled"]);
    unsubscribe();
    await service.stop();
  });

  it("does not publish registration or changed when initial persistence fails", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    mkdirSync(paths.filePath);
    const changed = vi.fn();
    service.onChanged(changed);
    const prepare = vi.fn(async () => "ok");
    await expect(
      service.begin({
        binding: bindingOf("v2-persist"),
        prepare,
        synthesize: async () => null,
        upload: async () => "om",
      }),
    ).rejects.toThrow("persistence");
    expect(service.get("v2-persist")).toBeNull();
    expect(changed).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
    await service.stop();
  });
});

describe("Lark voice summary audio", () => {
  it("wraps raw PCM16 into a real WAV container that round-trips", () => {
    const pcm = Buffer.from([0, 0, 1, 0, 255, 255]);
    const wav = wrapPcm16MonoWav(pcm, 24000);
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.toString("ascii", 8, 12)).toBe("WAVE");
    expect(parsePcm16MonoWav(wav)).toEqual({ sampleRate: 24000, pcm16: pcm });
  });

  it("normalizes real formats and rejects unknown ones", () => {
    expect(normalizeAudioFormat("pcm16")).toBe("wav");
    expect(normalizeAudioFormat("opus")).toBe("opus");
    expect(normalizeAudioFormat("mp3")).toBe("mp3");
    expect(normalizeAudioFormat("aac")).toBe("aac");
    expect(normalizeAudioFormat("silk")).toBe("silk");
    expect(normalizeAudioFormat("flac")).toBeNull();
  });
});

describe("B14 V1 responsibility regressions", () => {
  it("accepts the actual Sherpa format and delivers decodable Opus, not a WAV file", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    let uploaded: Buffer = Buffer.alloc(0);
    let format = "";
    const job = await service.start({
      binding: bindingOf("actual-pcm"),
      synthesize: async () => synth("pcm;rate=24000", pcmTone()),
      upload: async (audio, declared) => {
        uploaded = audio;
        format = declared;
        return "om-actual";
      },
    });
    expect(job.status).toBe("delivered");
    expect(format).toBe("opus");
    expect(uploaded.subarray(0, 4).toString()).toBe("OggS");
    expect(uploaded.includes(Buffer.from("OpusHead"))).toBe(true);
    const decoded = childProcess.spawnSync(
      "/opt/homebrew/bin/ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        "pipe:0",
        "-f",
        "s16le",
        "-ac",
        "1",
        "-ar",
        "24000",
        "pipe:1",
      ],
      { input: uploaded, timeout: 5000 },
    );
    fixturePids.push(decoded.pid);
    expect(decoded.status).toBe(0);
    expect(decoded.stdout.length).toBe(4800);
    expect(decoded.stdout.some((byte) => byte !== 0)).toBe(true);
    expect(readdirSync(paths.tmpRoot)).toEqual(["voice.json"]);
  });

  it("destroys an endless active stream and settles the pipeline on cancel", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    const stream = new PassThrough();
    stream.write(pcmTone());
    const upload = vi.fn(async () => "om");
    const task = service.start({
      binding: bindingOf("endless"),
      synthesize: async () => ({ stream, format: "wav" }),
      upload,
    });
    await vi.waitFor(() => expect(stream.listenerCount("data")).toBeGreaterThan(0));
    service.cancel("endless");
    expect(stream.destroyed).toBe(true);
    expect((await task).status).toBe("cancelled");
    expect(upload).not.toHaveBeenCalled();
    expect(readdirSync(paths.tmpRoot)).toEqual(["voice.json"]);
  });

  it("settles cancellation without waiting for synthesis and destroys its late stream", async () => {
    const service = new LarkVoiceSummaryService(servicePaths());
    let resolve!: (value: LarkVoiceSynthesis) => void;
    const task = service.start({
      binding: bindingOf("late"),
      synthesize: () =>
        new Promise<LarkVoiceSynthesis>((done) => {
          resolve = done;
        }),
      upload: async () => "om",
    });
    service.cancel("late");
    await expect(task).resolves.toMatchObject({ status: "cancelled" });
    const late = new PassThrough();
    resolve({ stream: late, format: "pcm;rate=24000" });
    await vi.waitFor(() => expect(late.destroyed).toBe(true));
    expect(service.get("late")?.status).toBe("cancelled");
  });

  it("stops an infinite provider promise and rejects all new starts", async () => {
    const service = new LarkVoiceSummaryService(servicePaths());
    const task = service.start({
      binding: bindingOf("stop"),
      synthesize: () => new Promise<LarkVoiceSynthesis>(() => {}),
      upload: async () => "om",
    });
    await service.stop();
    await service.stop();
    expect((await task).status).toBe("cancelled");
    await expect(
      service.start({
        binding: bindingOf("after-stop"),
        synthesize: async () => null,
        upload: async () => "om",
      }),
    ).rejects.toThrow("stopped");
  });

  it("reports encoder absence as unavailable and destroys the synthesis stream", async () => {
    const service = new LarkVoiceSummaryService({
      ...servicePaths(),
      encoderPath: "/nonexistent/b14-ffmpeg",
    });
    const stream = Readable.from([pcmTone()]);
    const upload = vi.fn(async () => "om");
    const job = await service.start({
      binding: bindingOf("missing-codec"),
      synthesize: async () => ({ stream, format: "pcm;rate=24000" }),
      upload,
    });
    expect(job.status).toBe("unavailable");
    expect(stream.destroyed).toBe(true);
    expect(upload).not.toHaveBeenCalled();
  });

  it.each([
    "pcm",
    "pcm;rate=0",
    "pcm;rate=24000;rate=16000",
    "pcm;rate=24000;channels=2",
    "pcm;rate=24000;bits=8",
    "pcm;rate=24000;endian=be",
    "pcm;rate=24000;unknown=x",
    "pcm;rate=24000oops",
    "s16be;rate=24000",
  ])("fails closed for ambiguous PCM metadata %s", async (format) => {
    const service = new LarkVoiceSummaryService(servicePaths());
    const upload = vi.fn(async () => "om");
    expect(
      (
        await service.start({
          binding: bindingOf(format),
          synthesize: async () => synth(format, pcmTone()),
          upload,
        })
      ).status,
    ).toBe("failed");
    expect(upload).not.toHaveBeenCalled();
  });

  it("validates and transcodes a real WAV instead of sending it unchanged", async () => {
    const service = new LarkVoiceSummaryService(servicePaths());
    let audio: Buffer = Buffer.alloc(0);
    const job = await service.start({
      binding: bindingOf("valid-wav"),
      synthesize: async () => synth("wav", wrapPcm16MonoWav(pcmTone(), 24000)),
      upload: async (bytes, format) => {
        expect(format).toBe("opus");
        audio = bytes;
        return "om";
      },
    });
    expect(job.status).toBe("delivered");
    expect(audio.subarray(0, 4).toString()).toBe("OggS");
  });

  it.each(["wav", "opus", "mp3", "aac", "ogg"])(
    "rejects corrupt %s bytes without upload",
    async (format) => {
      const service = new LarkVoiceSummaryService(servicePaths());
      const upload = vi.fn(async () => "om");
      const job = await service.start({
        binding: bindingOf(format),
        synthesize: async () => synth(format, Buffer.from("not audio")),
        upload,
      });
      expect(job.status).toBe("failed");
      expect(upload).not.toHaveBeenCalled();
    },
  );

  it("preserves unknown upload outcomes across cancel, restart and duplicate actions", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    let reject!: (error: Error) => void;
    const upload = vi.fn(
      () =>
        new Promise<string>((_resolve, fail) => {
          reject = fail;
        }),
    );
    const task = service.start({
      binding: bindingOf("remote"),
      synthesize: async () => synth("wav", wrapPcm16MonoWav(pcmTone(), 24000)),
      upload,
    });
    await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(service.cancel("remote").status).toBe("unknown");
    expect((await task).status).toBe("unknown");
    reject(new Error("remote outcome missing"));
    const restarted = new LarkVoiceSummaryService(paths);
    expect(
      (
        await restarted.start({
          binding: bindingOf("remote"),
          synthesize: async () => null,
          upload,
        })
      ).status,
    ).toBe("unknown");
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("associates a late definite receipt only with the original operation", async () => {
    const service = new LarkVoiceSummaryService(servicePaths());
    let resolve!: (value: string) => void;
    const upload = vi.fn(
      () =>
        new Promise<string>((done) => {
          resolve = done;
        }),
    );
    const task = service.start({
      binding: bindingOf("late-remote"),
      synthesize: async () => synth("wav", wrapPcm16MonoWav(pcmTone(), 24000)),
      upload,
    });
    await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    service.cancel("late-remote");
    expect((await task).status).toBe("unknown");
    resolve("om-definite");
    await vi.waitFor(() =>
      expect(service.get("late-remote")).toMatchObject({
        status: "delivered",
        replyTarget: "om-definite",
      }),
    );
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("does not publish an in-memory registration when initial persistence fails", async () => {
    const paths = servicePaths();
    mkdirSync(paths.filePath);
    const service = new LarkVoiceSummaryService({
      ...paths,
      filePath: path.join(paths.filePath, "ledger.json"),
    });
    rmSync(paths.filePath, { recursive: true });
    // A non-directory parent forces the actual atomic write to fail.
    mkdirSync(path.join(paths.tmpRoot, "block"));
    const invalid = new LarkVoiceSummaryService({
      filePath: path.join(paths.tmpRoot, "block", "ledger.json"),
      tmpRoot: paths.tmpRoot,
    });
    rmSync(path.join(paths.tmpRoot, "block"), { recursive: true });
    mkdirSync(path.join(paths.tmpRoot, "block", "ledger.json"), { recursive: true });
    const synthesize = vi.fn(async () => null);
    await expect(
      invalid.start({ binding: bindingOf("persist"), synthesize, upload: async () => "om" }),
    ).rejects.toThrow();
    expect(invalid.get("persist")).toBeNull();
    expect(synthesize).not.toHaveBeenCalled();
    expect(service.get("persist")).toBeNull();
  });

  it("does not return false delivered or replay after send succeeded but persistence failed", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    const upload = vi.fn(async () => {
      rmSync(paths.filePath);
      mkdirSync(paths.filePath);
      return "om-sent";
    });
    await expect(
      service.start({
        binding: bindingOf("sent-disk-fail"),
        synthesize: async () => synth("wav", wrapPcm16MonoWav(pcmTone(), 24000)),
        upload,
      }),
    ).rejects.toThrow();
    expect(service.get("sent-disk-fail")?.status).toBe("unknown");
    rmSync(paths.filePath, { recursive: true });
    await expect(
      service.start({ binding: bindingOf("sent-disk-fail"), synthesize: async () => null, upload }),
    ).resolves.toMatchObject({ status: "unknown" });
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("pins unknown and old unbounded bindings; prunes only expired bounded bindings", async () => {
    const paths = servicePaths();
    let now = 1000;
    const service = new LarkVoiceSummaryService({
      ...paths,
      now: () => now,
      maxJobs: 1,
      retentionMs: 10,
    });
    const binding = { ...bindingOf("ttl"), expiresAt: 1100 };
    await service.start({ binding, synthesize: async () => null, upload: async () => "om" });
    now = 1050;
    await expect(
      service.start({
        binding: bindingOf("new"),
        synthesize: async () => null,
        upload: async () => "om",
      }),
    ).rejects.toThrow("limit");
    now = 1101;
    await expect(
      service.start({ binding, synthesize: async () => null, upload: async () => "om" }),
    ).rejects.toThrow("expired");
    await expect(
      service.start({
        binding: bindingOf("new"),
        synthesize: async () => null,
        upload: async () => "om",
      }),
    ).resolves.toMatchObject({ status: "unavailable" });
    const restarted = new LarkVoiceSummaryService({
      ...paths,
      now: () => 100000,
      maxJobs: 1,
      retentionMs: 10,
    });
    await expect(
      restarted.start({
        binding: bindingOf("next"),
        synthesize: async () => null,
        upload: async () => "om",
      }),
    ).rejects.toThrow("limit");
  });
});

describe("B14 V1 bounded resources", () => {
  it("reads an expired unknown across two retentions without renewing or making room", async () => {
    const paths = servicePaths();
    let now = 1000;
    const options = { ...paths, now: () => now, retentionMs: 10, maxJobs: 1 };
    let service = new LarkVoiceSummaryService(options);
    const binding = { ...bindingOf("unknown-expiry"), expiresAt: 1010 };
    const synthesize = vi.fn(async () => synth("pcm;rate=24000", pcmTone()));
    const upload = vi.fn(async () => {
      throw new Error("remote unknown");
    });
    const first = await service.start({ binding, synthesize, upload });
    expect(first.status).toBe("unknown");
    await service.stop();
    for (now of [1020, 1040]) {
      service = new LarkVoiceSummaryService(options);
      expect(service.get(binding.actionId)).toEqual(first);
      expect(service.cancel(binding.actionId)).toEqual(first);
      await expect(
        service.start({
          binding: {
            ...binding,
            summaryText: "changed",
            operator: { principal: "other", unionId: null, openId: "other" },
          },
          synthesize,
          upload,
        }),
      ).resolves.toEqual(first);
      await expect(
        service.start({
          binding: { ...bindingOf("new"), expiresAt: now + 10 },
          synthesize,
          upload,
        }),
      ).rejects.toThrow("limit");
      expect(JSON.parse(readFileSync(paths.filePath, "utf8")).jobs).toEqual([first]);
      await service.stop();
    }
    expect(synthesize).toHaveBeenCalledOnce();
    expect(upload).toHaveBeenCalledOnce();
  });
  it("prunes expired terminal facts on read and restart, without requiring a new action", async () => {
    const paths = servicePaths();
    let now = 1000;
    const options = { ...paths, now: () => now, retentionMs: 10 };
    const service = new LarkVoiceSummaryService(options);
    await service.start({
      binding: { ...bindingOf("expired-read"), expiresAt: 1010 },
      synthesize: async () => null,
      upload: async () => "om",
    });
    now = 1011;
    expect(service.get("expired-read")).toBeNull();
    now = 2000;
    await service.start({
      binding: { ...bindingOf("expired-restart"), expiresAt: 2010 },
      synthesize: async () => null,
      upload: async () => "om",
    });
    now = 2011;
    const restarted = new LarkVoiceSummaryService(options);
    expect(JSON.parse(readFileSync(paths.filePath, "utf8")).jobs).toEqual([]);
    expect(restarted.get("expired-restart")).toBeNull();
  });
  it.each([
    ["opus", "libopus", "opus"],
    ["mp3", "libmp3lame", "mp3"],
    ["aac", "aac", "adts"],
    ["ogg", "libopus", "ogg"],
  ])("decodes a genuine %s input and delivers real Opus", async (format, codec, container) => {
    const encoded = childProcess.spawnSync(
      "/opt/homebrew/bin/ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        "pipe:0",
        "-c:a",
        codec,
        "-f",
        container,
        "pipe:1",
      ],
      { input: wrapPcm16MonoWav(pcmTone(), 24000), timeout: 5000 },
    );
    fixturePids.push(encoded.pid);
    expect(encoded.status).toBe(0);
    const service = new LarkVoiceSummaryService(servicePaths());
    let uploaded: Buffer = Buffer.alloc(0);
    const job = await service.start({
      binding: bindingOf(`container-${format}`),
      synthesize: async () => synth(format, encoded.stdout),
      upload: async (bytes, outputFormat) => {
        expect(outputFormat).toBe("opus");
        uploaded = bytes;
        return "om";
      },
    });
    expect(job.status).toBe("delivered");
    const decoded = childProcess.spawnSync(
      "/opt/homebrew/bin/ffmpeg",
      ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-f", "s16le", "-ac", "1", "pipe:1"],
      { input: uploaded, timeout: 5000 },
    );
    fixturePids.push(decoded.pid);
    expect(decoded.status).toBe(0);
    expect(decoded.stdout.length).toBeGreaterThan(0);
    expect(decoded.stdout.some((byte) => byte !== 0)).toBe(true);
  });

  it.each([28, 32])(
    "rejects conflicting WAV PCM byte-rate/block-align at header offset %s",
    async (offset) => {
      const wav = wrapPcm16MonoWav(pcmTone(), 24000);
      if (offset === 28) wav.writeUInt32LE(100, offset);
      else wav.writeUInt16LE(4, offset);
      const upload = vi.fn(async () => "om");
      const service = new LarkVoiceSummaryService(servicePaths());
      expect(
        (
          await service.start({
            binding: bindingOf(`wav-conflict-${offset}`),
            synthesize: async () => synth("wav", wav),
            upload,
          })
        ).status,
      ).toBe("failed");
      expect(upload).not.toHaveBeenCalled();
    },
  );

  it("removes provider/upload abort listeners and clears the job deadline after success", async () => {
    const service = new LarkVoiceSummaryService({ ...servicePaths(), deadlineMs: 90017 });
    const scheduled = vi.spyOn(globalThis, "setTimeout");
    const cleared = vi.spyOn(globalThis, "clearTimeout");
    let signal!: AbortSignal;
    await service.start({
      binding: bindingOf("listeners"),
      synthesize: async (_text, received) => {
        signal = received;
        return synth("pcm;rate=24000", pcmTone());
      },
      upload: async (_bytes, _format, received) => {
        expect(received).toBe(signal);
        return "om";
      },
    });
    const index = scheduled.mock.calls.findIndex((args) => args[1] === 90017);
    expect(index).toBeGreaterThanOrEqual(0);
    expect(cleared).toHaveBeenCalledWith(scheduled.mock.results[index].value);
    expect(getEventListeners(signal, "abort")).toHaveLength(0);
    await service.stop();
  });

  it("fails a stalled PCM stream at its deadline and removes private resources", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService({ ...paths, deadlineMs: 100 });
    const stream = new PassThrough();
    stream.write(pcmTone());
    const upload = vi.fn(async () => "om");
    const job = await service.start({
      binding: bindingOf("stream-deadline"),
      synthesize: async () => ({ stream, format: "pcm;rate=24000" }),
      upload,
    });
    expect(job.status).toBe("failed");
    expect(stream.destroyed).toBe(true);
    expect(stream.closed).toBe(true);
    expect(upload).not.toHaveBeenCalled();
    expect(readdirSync(paths.tmpRoot)).toEqual(["voice.json"]);
  });

  it("kills an active encoder on stop, waits for ESRCH and removes its lease", async () => {
    const paths = servicePaths();
    const executable = path.join(paths.tmpRoot, "encoder-fixture");
    const pidFile = path.join(paths.tmpRoot, "fixture-pid");
    writeFileSync(
      executable,
      `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);\n`,
      { mode: 0o700 },
    );
    const service = new LarkVoiceSummaryService({ ...paths, encoderPath: executable });
    const task = service.start({
      binding: bindingOf("encoder-stop"),
      synthesize: async () => synth("pcm;rate=24000", pcmTone()),
      upload: async () => "om",
    });
    await vi.waitFor(() => expect(readFileSync(pidFile, "utf8")).toMatch(/^\d+$/));
    const pid = Number(readFileSync(pidFile, "utf8"));
    expect(() => process.kill(pid, 0)).not.toThrow();
    await service.stop();
    expect((await task).status).toBe("cancelled");
    expect(readdirSync(paths.tmpRoot).filter((name) => name.startsWith("lark-voice-"))).toEqual([]);
  });

  it("limits encoded output and waits for the producing child to exit", async () => {
    const paths = servicePaths();
    const executable = path.join(paths.tmpRoot, "encoder-size-fixture");
    writeFileSync(
      executable,
      `#!${process.execPath}\nsetInterval(() => process.stdout.write(Buffer.alloc(4096)), 1);\n`,
      { mode: 0o700 },
    );
    const service = new LarkVoiceSummaryService({
      ...paths,
      encoderPath: executable,
      maxAudioBytes: 1000,
    });
    const upload = vi.fn(async () => "om");
    expect(
      (
        await service.start({
          binding: bindingOf("encoded-cap"),
          synthesize: async () => synth("pcm;rate=24000", Buffer.alloc(100)),
          upload,
        })
      ).status,
    ).toBe("failed");
    expect(upload).not.toHaveBeenCalled();
    expect(readdirSync(paths.tmpRoot).filter((name) => name.startsWith("lark-voice-"))).toEqual([]);
  });

  it("keeps an unconfirmed remote job pinned even beyond retention while its binding is valid", async () => {
    let now = 1000;
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService({
      ...paths,
      now: () => now,
      maxJobs: 1,
      retentionMs: 10,
      deadlineMs: 100,
    });
    const upload = vi.fn(() => new Promise<string>(() => {}));
    expect(
      (
        await service.start({
          binding: { ...bindingOf("pinned"), expiresAt: 10000 },
          synthesize: async () => synth("pcm;rate=24000", pcmTone()),
          upload,
        })
      ).status,
    ).toBe("unknown");
    now = 9000;
    const restarted = new LarkVoiceSummaryService({
      ...paths,
      now: () => now,
      maxJobs: 1,
      retentionMs: 10,
    });
    const synthesize = vi.fn(async () => null);
    await expect(
      restarted.start({ binding: bindingOf("capacity"), synthesize, upload }),
    ).rejects.toThrow("limit");
    expect(synthesize).not.toHaveBeenCalled();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(restarted.get("pinned")?.status).toBe("unknown");
  });

  it("cleans only a ledger-owned dead-process lease, not live, unproven or symlink directories", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    await service.start({
      binding: bindingOf("lease"),
      synthesize: async () => null,
      upload: async () => "om",
    });
    const operationId = service.get("lease")!.operationId!;
    const dead = childProcess.spawnSync(process.execPath, ["-e", ""]);
    fixturePids.push(dead.pid);
    expect(dead.status).toBe(0);
    const owner = createHash("sha256").update(path.resolve(paths.filePath)).digest("hex");
    const prefix = `lark-voice-${owner.slice(0, 16)}-`;
    const createLease = (name: string, pid: number, leaseOwner = owner) => {
      const directory = path.join(paths.tmpRoot, prefix + name);
      mkdirSync(directory, { mode: 0o700 });
      writeFileSync(
        path.join(directory, "lease.json"),
        JSON.stringify({
          owner: leaseOwner,
          pid,
          actionId: "lease",
          operationId,
        }),
        { mode: 0o600 },
      );
      return directory;
    };
    const stale = createLease("stale", dead.pid);
    const secondStale = createLease("stale2", dead.pid);
    const live = createLease("live", process.pid);
    const other = createLease("other", dead.pid, "another-owner");
    const linked = path.join(paths.tmpRoot, prefix + "link");
    symlinkSync(other, linked);
    const restarted = new LarkVoiceSummaryService(paths);
    expect(restarted.get("lease")?.operationId).toBe(operationId);
    expect(readdirSync(paths.tmpRoot)).not.toContain(path.basename(stale));
    expect(readdirSync(paths.tmpRoot)).not.toContain(path.basename(secondStale));
    expect(statSync(live).isDirectory()).toBe(true);
    expect(statSync(other).isDirectory()).toBe(true);
    expect(statSync(linked).isDirectory()).toBe(true);
  });
});

describe("Lark durable voice summary", () => {
  it("explicitly retries a pre-delivery unavailable job after configuration changes", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    const binding = {
      ...bindingOf("retry-unavailable"),
      expiresAt: Date.now() + 60000,
      operator: { principal: "ou-user", openId: "ou-user", unionId: null },
    };
    const upload = vi.fn(async () => "om-retry");
    const unavailable = { binding, synthesize: async () => null, upload };
    expect((await service.start(unavailable)).status).toBe("unavailable");
    const firstOperation = service.get(binding.actionId)!.operationId;
    const repaired = {
      binding,
      synthesize: async () => synth("pcm;rate=24000", pcmTone()),
      upload,
    };
    expect((await service.start(repaired)).status).toBe("unavailable");
    expect(
      (
        await service.start({
          ...repaired,
          retry: true,
          binding: {
            ...binding,
            operator: { principal: "union-user", openId: "ou-user", unionId: "union-user" },
          },
        })
      ).status,
    ).toBe("delivered");
    expect(service.get(binding.actionId)!.binding.operator).toEqual(binding.operator);
    expect(service.get(binding.actionId)!.operationId).not.toBe(firstOperation);
    expect(JSON.parse(readFileSync(paths.filePath, "utf8")).jobs).toHaveLength(1);
    expect(upload).toHaveBeenCalledOnce();
    await service.stop();
  });
  it("synthesizes, encodes, and delivers once per action id", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    const synthesize = vi.fn(async () => synth("pcm;rate=24000", pcmTone()));
    const upload = vi.fn(async () => "reply-url-1");
    const job = await service.start({ binding: bindingOf("act-1"), synthesize, upload });
    expect(job).toMatchObject({
      actionId: "act-1",
      status: "delivered",
      replyTarget: "reply-url-1",
    });
    expect(synthesize).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("is idempotent: reusing an action id returns the persisted job and never re-sends", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    const synthesize = vi.fn(async () => synth("pcm;rate=24000", pcmTone()));
    const upload = vi.fn(async () => "reply-url");
    await service.start({ binding: bindingOf("act-1"), synthesize, upload });
    const second = await service.start({ binding: bindingOf("act-1"), synthesize, upload });
    expect(second.status).toBe("delivered");
    expect(synthesize).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("records a transient failure and does not re-send on re-start", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    const synthesize = vi
      .fn()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(synth("pcm;rate=24000", pcmTone()));
    const upload = vi.fn(async () => "reply-url");
    await service.start({ binding: bindingOf("act-1"), synthesize, upload });
    expect(service.get("act-1")?.status).toBe("failed");
    const again = await service.start({ binding: bindingOf("act-1"), synthesize, upload });
    expect(again.status).toBe("failed");
    expect(synthesize).toHaveBeenCalledTimes(1);
  });

  it("marks missing TTS dependency as unavailable without failing the text answer", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    const upload = vi.fn(async () => "reply-url");
    const job = await service.start({
      binding: bindingOf("act-1"),
      synthesize: async () => null,
      upload,
    });
    expect(job.status).toBe("unavailable");
    expect(upload).not.toHaveBeenCalled();
  });

  it("keeps a cancelled job terminal and does not deliver on a late synthesis receipt", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    let resolveSynth!: (value: LarkVoiceSynthesis) => void;
    const synthesize = vi.fn(
      () =>
        new Promise<LarkVoiceSynthesis>((done) => {
          resolveSynth = done;
        }),
    );
    const upload = vi.fn(async () => "reply-url");
    const started = service.start({ binding: bindingOf("act-1"), synthesize, upload });
    expect(service.cancel("act-1").status).toBe("cancelled");
    resolveSynth(synth("pcm;rate=24000", Buffer.from([0, 0, 1, 0])));
    await started;
    expect(service.get("act-1")?.status).toBe("cancelled");
    expect(upload).not.toHaveBeenCalled();
  });

  it("encodes raw PCM into a real Opus container instead of faking the suffix", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    const pcm = Buffer.from([0, 0, 1, 0, 255, 255]);
    let uploaded: Buffer | null = null;
    let uploadedFormat: string | null = null;
    const job = await service.start({
      binding: bindingOf("act-1"),
      synthesize: async () => synth("pcm16le;rate=24000", pcm),
      upload: async (audio, format) => {
        uploaded = audio;
        uploadedFormat = format;
        return "reply-url";
      },
    });
    expect(job.status).toBe("delivered");
    expect(uploadedFormat).toBe("opus");
    expect(uploaded!.toString("ascii", 0, 4)).toBe("OggS");
    expect(uploaded!.includes(Buffer.from("OpusHead"))).toBe(true);
  });

  it("fails raw PCM without a sample rate rather than guessing a fake container", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    const job = await service.start({
      binding: bindingOf("act-1"),
      synthesize: async () => synth("pcm", Buffer.from([0, 0])),
      upload: async () => "reply-url",
    });
    expect(job.status).toBe("failed");
    expect(job.error).toContain("sample rate");
  });

  it("fails on an unrecognized audio format", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    const job = await service.start({
      binding: bindingOf("act-1"),
      synthesize: async () => synth("flac", Buffer.from("audio")),
      upload: async () => "reply-url",
    });
    expect(job.status).toBe("failed");
    expect(job.error).toContain("Unsupported audio format");
  });

  it("enforces the audio size cap and cleans up the temporary file", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService({ ...paths, maxAudioBytes: 4 });
    const job = await service.start({
      binding: bindingOf("act-1"),
      synthesize: async () => synth("mp3", Buffer.from("way-too-large")),
      upload: async () => "reply-url",
    });
    expect(job.status).toBe("failed");
    expect(job.error).toContain("size limit");
    expect(readdirSync(paths.tmpRoot).filter((name) => name.startsWith("lark-voice-"))).toEqual([]);
  });

  it("enforces the summary length cap before synthesizing", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService({ ...paths, maxSummaryChars: 4 });
    const synthesize = vi.fn(async () => synth("mp3", Buffer.from("audio")));
    await expect(
      service.start({
        binding: bindingOf("act-1", "这条摘要太长了"),
        synthesize,
        upload: async () => "reply-url",
      }),
    ).rejects.toThrow("length limit");
    expect(synthesize).not.toHaveBeenCalled();
  });

  it("single-flights concurrent starts for the same action id", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    let resolveSynth!: (value: LarkVoiceSynthesis) => void;
    const synthesize = vi.fn(
      () =>
        new Promise<LarkVoiceSynthesis>((done) => {
          resolveSynth = done;
        }),
    );
    const upload = vi.fn(async () => "reply-url");
    const first = service.start({ binding: bindingOf("act-1"), synthesize, upload });
    const second = service.start({ binding: bindingOf("act-1"), synthesize, upload });
    resolveSynth(synth("pcm;rate=24000", pcmTone()));
    const [a, b] = await Promise.all([first, second]);
    expect(a.status).toBe("delivered");
    expect(b.status).toBe("delivered");
    expect(a.actionId).toBe(b.actionId);
    expect(synthesize).toHaveBeenCalledTimes(1);
    expect(JSON.parse(readFileSync(service.getFilePath(), "utf8")).jobs).toHaveLength(1);
  });

  it("recovers an interrupted non-terminal job as failed on restart", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    void service.start({
      binding: bindingOf("act-1"),
      synthesize: () => new Promise<LarkVoiceSynthesis>(() => {}),
      upload: async () => "reply-url",
    });
    expect(service.get("act-1")?.status).toBe("synthesizing");
    const restarted = new LarkVoiceSummaryService(paths);
    expect(restarted.get("act-1")).toMatchObject({
      status: "failed",
      error: "interrupted before completion",
    });
    await service.stop();
  });

  it("rejects big-endian raw PCM instead of mis-wrapping it as little-endian WAV", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService(paths);
    const job = await service.start({
      binding: bindingOf("act-1"),
      synthesize: async () => synth("s16be", Buffer.from([0, 0, 1, 0])),
      upload: async () => "reply-url",
    });
    expect(job.status).toBe("failed");
    expect(job.error).toContain("Unsupported audio format");
  });

  it("enforces the job cap and persists a private ledger with restart recovery", async () => {
    const paths = servicePaths();
    const service = new LarkVoiceSummaryService({ ...paths, maxJobs: 1 });
    await service.start({
      binding: bindingOf("act-1"),
      synthesize: async () => synth("pcm;rate=24000", pcmTone()),
      upload: async () => "reply-url",
    });
    await expect(
      service.start({
        binding: bindingOf("act-2"),
        synthesize: async () => synth("pcm;rate=24000", pcmTone()),
        upload: async () => "reply-url",
      }),
    ).rejects.toThrow("limit");
    expect(statSync(paths.filePath).mode & 0o777).toBe(0o600);
    const restarted = new LarkVoiceSummaryService(paths);
    expect(restarted.get("act-1")).toMatchObject({ status: "delivered", replyTarget: "reply-url" });
  });
});
