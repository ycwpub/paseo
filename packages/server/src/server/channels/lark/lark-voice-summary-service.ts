import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  createWriteStream,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import {
  LarkVoiceSummaryStatusSchema,
  type LarkVoiceSummaryStatus,
} from "@getpaseo/protocol/channel/lark/voice-summary-rpc-schemas";
import { ensurePrivateFile, writePrivateFileAtomicSync } from "../../private-files.js";
import { parsePcm16MonoWav, parsePcmRateFromFormat } from "../../speech/audio.js";
import type { LarkDeliveryGuard } from "./lark-transport-types.js";

export type { LarkVoiceSummaryStatus };

/**
 * One durable operation per answer action. Remote intent is recorded before invoking
 * upload/delivery: an unconfirmed outcome is never made replayable by cancellation.
 */

export interface LarkVoiceOperator {
  principal: string;
  unionId: string | null;
  openId: string | null;
}

export interface LarkVoiceSummaryBinding {
  /** One per final answer. Reusing this id is idempotent and never re-sends. */
  actionId: string;
  answerId: string;
  operator: LarkVoiceOperator;
  revision: number;
  summaryText: string;
  /** Trusted upstream card expiry. Legacy bindings without an expiry remain pinned. */
  expiresAt?: number;
  /** Frozen by the channel owner from its canonical final-answer ledger. */
  source?: {
    agentId: string;
    invocationId: string;
    turnId: string;
    carrierId: string;
    botId: string;
    appId: string;
    chatId: string;
    sourceMessageId: string;
    answerMessageId: string;
  };
}

export interface LarkVoiceSynthesis {
  stream: Readable;
  format: string;
}

export interface LarkVoiceSummaryJob {
  actionId: string;
  binding: LarkVoiceSummaryBinding;
  status: LarkVoiceSummaryStatus;
  audioFormat: string | null;
  audioBytes: number | null;
  replyTarget: string | null;
  error: string | null;
  updatedAt: number;
  operationId?: string;
}

const TERMINAL: ReadonlySet<LarkVoiceSummaryStatus> = new Set([
  "delivered",
  "cancelled",
  "failed",
  "unavailable",
  "unknown",
]);

const BindingSchema = z.object({
  actionId: z.string().min(1),
  answerId: z.string().min(1),
  operator: z.object({
    principal: z.string().min(1),
    unionId: z.string().nullable(),
    openId: z.string().nullable(),
  }),
  revision: z.number().int().nonnegative(),
  summaryText: z.string(),
  expiresAt: z.number().finite().nonnegative().optional(),
  source: z
    .object({
      agentId: z.string().min(1),
      invocationId: z.string().min(1),
      turnId: z.string().min(1),
      carrierId: z.string().min(1),
      botId: z.string().min(1),
      appId: z.string().min(1),
      chatId: z.string().min(1),
      sourceMessageId: z.string().min(1),
      answerMessageId: z.string().min(1),
    })
    .optional(),
});

const JobSchema = z.object({
  actionId: z.string().min(1),
  binding: BindingSchema,
  status: LarkVoiceSummaryStatusSchema,
  audioFormat: z.string().nullable(),
  audioBytes: z.number().finite().nonnegative().nullable(),
  replyTarget: z.string().nullable(),
  error: z.string().nullable(),
  updatedAt: z.number().finite().nonnegative(),
  operationId: z.string().uuid().optional(),
});

const StoreSchema = z.object({
  version: z.literal(1),
  jobs: z.array(JobSchema).max(5000),
});

function copyJob(job: LarkVoiceSummaryJob): LarkVoiceSummaryJob {
  return {
    ...job,
    binding: {
      ...job.binding,
      operator: { ...job.binding.operator },
      ...(job.binding.source ? { source: { ...job.binding.source } } : {}),
    },
  };
}

function canRetryJob(
  existing: LarkVoiceSummaryJob | undefined,
  binding: LarkVoiceSummaryBinding,
  now: number,
): boolean {
  if (!existing || !["unavailable", "failed", "cancelled"].includes(existing.status)) return false;
  if (
    existing.replyTarget ||
    existing.binding.expiresAt === undefined ||
    now >= existing.binding.expiresAt
  )
    return false;
  if (existing.binding.operator.openId !== binding.operator.openId) return false;
  if (
    binding.operator.openId === null &&
    existing.binding.operator.principal !== binding.operator.principal
  )
    return false;
  return (
    JSON.stringify({ ...existing.binding, operator: binding.operator }) === JSON.stringify(binding)
  );
}

/** Real audio container formats produced by the TTS providers. */
export type LarkAudioFormat = "wav" | "opus" | "mp3" | "aac" | "ogg" | "silk";

const RAW_PCM_FORMATS = new Set(["pcm", "pcm16", "pcm16le", "s16le"]);

export function normalizeAudioFormat(format: string): LarkAudioFormat | null {
  const value = format.trim().toLowerCase();
  if (value === "wav" || value === "wave") return "wav";
  if (RAW_PCM_FORMATS.has(value.split(";")[0].trim())) return "wav";
  if (value === "opus" || value === "ogg-opus" || value === "opus-in-ogg") return "opus";
  if (value === "mp3" || value === "mpeg" || value === "audio/mpeg") return "mp3";
  if (value === "aac") return "aac";
  if (value === "ogg" || value === "vorbis") return "ogg";
  if (value === "silk") return "silk";
  return null;
}

/** Wrap raw PCM16 mono samples into a real WAV container. Never a fake suffix rename. */
export function wrapPcm16MonoWav(pcm16: Buffer, sampleRate: number): Buffer {
  if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000) {
    throw new Error(`Invalid WAV sample rate: ${sampleRate}`);
  }
  if (pcm16.length % 2 !== 0) {
    throw new Error("PCM16 WAV data length must be even");
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm16.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm16.length, 40);
  return Buffer.concat([header, pcm16]);
}

async function collectToTempFile(
  stream: Readable,
  filePath: string,
  maxBytes: number,
  signal: AbortSignal,
): Promise<number> {
  let bytes = 0;
  const counter = new Transform({
    transform(chunk: Buffer | string, _encoding, callback) {
      const length = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
      bytes += length;
      if (bytes > maxBytes) {
        callback(new Error("Lark voice summary audio exceeds size limit"));
        return;
      }
      callback(null, chunk);
    },
  });
  await pipeline(stream, counter, createWriteStream(filePath, { mode: 0o600 }), { signal });
  return bytes;
}

class EncoderUnavailable extends Error {}

function pcmRate(format: string): number {
  const [, ...parameters] = format.trim().toLowerCase().split(";");
  const seen = new Set<string>();
  for (const parameter of parameters) {
    const match = /^\s*(rate|channels|bits|endian)\s*=\s*(\d+|le)\s*$/.exec(parameter);
    if (!match || seen.has(match[1])) throw new Error("Invalid PCM metadata");
    const [, key, value] = match;
    seen.add(key);
    if (
      (key === "channels" && value !== "1") ||
      (key === "bits" && value !== "16") ||
      (key === "endian" && value !== "le")
    )
      throw new Error("PCM requires PCM16 little-endian mono");
  }
  const rate = parsePcmRateFromFormat(format);
  if (!seen.has("rate") || rate === null || rate < 8000 || rate > 192000) {
    throw new Error("Invalid PCM sample rate");
  }
  return rate;
}

function validateWav(raw: Buffer): void {
  if (raw.length < 44 || raw.readUInt32LE(4) !== raw.length - 8) {
    throw new Error("Invalid WAV length");
  }
  let offset = 12;
  const seen = new Set<string>();
  while (offset < raw.length) {
    if (offset + 8 > raw.length) throw new Error("Truncated WAV chunk");
    const size = raw.readUInt32LE(offset + 4);
    const id = raw.toString("ascii", offset, offset + 4);
    if (seen.has(id) && (id === "fmt " || id === "data")) throw new Error("Duplicate WAV chunk");
    seen.add(id);
    if (id === "fmt " && size < 16) throw new Error("Invalid WAV fmt chunk");
    if (offset + 8 + size > raw.length) throw new Error("Truncated WAV payload");
    if (
      id === "fmt " &&
      (raw.readUInt16LE(offset + 20) !== 2 ||
        raw.readUInt32LE(offset + 16) !== raw.readUInt32LE(offset + 12) * 2)
    )
      throw new Error("Conflicting WAV PCM metadata");
    offset += 8 + size + (size % 2);
    if (offset > raw.length) throw new Error("Truncated WAV payload");
  }
  const parsed = parsePcm16MonoWav(raw);
  if (!parsed.pcm16.length || parsed.sampleRate < 8000 || parsed.sampleRate > 192000) {
    throw new Error("Invalid WAV audio");
  }
}

function encoderInput(raw: Buffer, declared: string): { bytes: Buffer; demuxer: string } {
  const base = declared.trim().toLowerCase().split(";")[0].trim();
  if (RAW_PCM_FORMATS.has(base)) {
    if (!raw.length) throw new Error("Empty PCM audio");
    return { bytes: wrapPcm16MonoWav(raw, pcmRate(declared)), demuxer: "wav" };
  }
  const format = normalizeAudioFormat(declared);
  if (!format) throw new Error("Unsupported audio format");
  if (format === "wav") {
    validateWav(raw);
    return { bytes: raw, demuxer: "wav" };
  }
  if ((format === "opus" || format === "ogg") && raw.subarray(0, 4).toString() === "OggS") {
    if (format === "opus" && !raw.includes(Buffer.from("OpusHead"))) {
      throw new Error("Invalid Opus container");
    }
    return { bytes: raw, demuxer: "ogg" };
  }
  if (
    format === "mp3" &&
    (raw.subarray(0, 3).toString() === "ID3" ||
      (raw.length > 1 && raw[0] === 0xff && (raw[1] & 0xe0) === 0xe0))
  )
    return { bytes: raw, demuxer: "mp3" };
  if (format === "aac" && raw.length > 1 && raw[0] === 0xff && (raw[1] & 0xf6) === 0xf0) {
    return { bytes: raw, demuxer: "aac" };
  }
  throw new Error("Invalid audio container");
}

/** Race non-cooperative SDK/provider promises without retaining an abort listener. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    if (signal.aborted) {
      void promise.catch(() => {});
      reject(signal.reason);
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    void promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function encodeOpus(
  executable: string,
  inputFile: string,
  demuxer: string,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Buffer> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(
      executable,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-xerror",
        "-err_detect",
        "explode",
        "-protocol_whitelist",
        "file,pipe",
        "-f",
        demuxer,
        "-i",
        inputFile,
        "-map",
        "0:a:0",
        "-vn",
        "-ac",
        "1",
        "-c:a",
        "libopus",
        "-f",
        "opus",
        "pipe:1",
      ],
      {
        stdio: ["ignore", "pipe", "pipe"],
        env: { PATH: "/usr/bin:/bin", LANG: "C" },
      },
    );
    const chunks: Buffer[] = [];
    let bytes = 0;
    let error: Error | null = null;
    let diagnostic = "";
    const abort = () => child.kill("SIGKILL");
    signal.addEventListener("abort", abort, { once: true });
    child.on("error", (cause: NodeJS.ErrnoException) => {
      error =
        cause.code === "ENOENT" || cause.code === "EACCES"
          ? new EncoderUnavailable("Voice encoder unavailable")
          : new Error("Voice encoder could not start");
    });
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        error = new Error("Lark voice summary encoded audio exceeds size limit");
        child.kill("SIGKILL");
      } else chunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (diagnostic.length < 4096) diagnostic += chunk.subarray(0, 4096).toString();
    });
    child.on("close", (code) => {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) return reject(signal.reason);
      if (error) return reject(error);
      if (code !== 0)
        return reject(
          /Unknown encoder.*libopus|Encoder.*libopus.*not found/.test(diagnostic)
            ? new EncoderUnavailable("Voice Opus encoder unavailable")
            : new Error("Voice audio decoding or encoding failed"),
        );
      const result = Buffer.concat(chunks);
      if (
        !result.length ||
        result.subarray(0, 4).toString() !== "OggS" ||
        !result.includes(Buffer.from("OpusHead"))
      )
        return reject(new Error("Invalid encoded Opus"));
      resolve(result);
    });
  });
}

interface ActiveJob {
  controller: AbortController;
  stream?: Readable;
  cancelled: boolean;
}

export interface LarkVoicePreparation {
  (binding: LarkVoiceSummaryBinding, signal: AbortSignal): Promise<string | null>;
  /** The returned promise settles only after owned native resources have closed. */
  cancellationSettlesResources?: boolean;
}

export interface LarkVoiceSummaryInput {
  binding: LarkVoiceSummaryBinding;
  guard?: LarkDeliveryGuard;
  /** Explicit user retry only; unknown/delivered operations can never be replayed. */
  retry?: boolean;
  prepare?: LarkVoicePreparation;
  synthesize: (text: string, signal: AbortSignal) => Promise<LarkVoiceSynthesis | null>;
  upload: (audio: Buffer, format: string, signal: AbortSignal) => Promise<string>;
  resolveReceipt?: () => string | null;
}

class PreparationFailed extends Error {}

/** One daemon owner per voice summary ledger. Durable, bounded, one job per action id. */
export class LarkVoiceSummaryService {
  private readonly records = new Map<string, LarkVoiceSummaryJob>();
  private readonly inflight = new Map<string, Promise<LarkVoiceSummaryJob>>();
  private readonly filePath: string;
  private readonly now: () => number;
  private readonly maxJobs: number;
  private readonly maxSummaryChars: number;
  private readonly maxOriginalChars: number;
  private readonly maxAudioBytes: number;
  private readonly tmpRoot: string;
  private readonly encoderPath: string;
  private readonly deadlineMs: number;
  private readonly retentionMs: number;
  private readonly active = new Map<string, ActiveJob>();
  private stopped = false;
  private stopping: Promise<void> | null = null;
  private readonly leaseOwner: string;
  private readonly listeners = new Set<(job: LarkVoiceSummaryJob) => void>();

  constructor(options: {
    filePath: string;
    now?: () => number;
    maxJobs?: number;
    maxSummaryChars?: number;
    maxOriginalChars?: number;
    maxAudioBytes?: number;
    tmpRoot?: string;
    encoderPath?: string;
    deadlineMs?: number;
    retentionMs?: number;
  }) {
    this.filePath = options.filePath;
    this.now = options.now ?? Date.now;
    this.maxJobs = z
      .number()
      .int()
      .min(1)
      .max(5000)
      .parse(options.maxJobs ?? 5000);
    this.maxSummaryChars = z
      .number()
      .int()
      .min(1)
      .parse(options.maxSummaryChars ?? 4000);
    this.maxOriginalChars = z
      .number()
      .int()
      .positive()
      .parse(options.maxOriginalChars ?? 64_000);
    this.maxAudioBytes = z
      .number()
      .int()
      .min(1)
      .parse(options.maxAudioBytes ?? 20 * 1024 * 1024);
    this.tmpRoot = options.tmpRoot ?? tmpdir();
    this.encoderPath =
      options.encoderPath ??
      ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"].find((file) =>
        existsSync(file),
      ) ??
      "/usr/bin/ffmpeg";
    this.deadlineMs = z
      .number()
      .int()
      .positive()
      .max(120_000)
      .parse(options.deadlineMs ?? 60_000);
    this.retentionMs = z
      .number()
      .int()
      .positive()
      .parse(options.retentionMs ?? 24 * 60 * 60_000);
    this.leaseOwner = createHash("sha256").update(path.resolve(this.filePath)).digest("hex");
    if (existsSync(this.filePath)) {
      ensurePrivateFile(this.filePath);
      const stored = StoreSchema.parse(JSON.parse(readFileSync(this.filePath, "utf8")));
      let interrupted = false;
      for (const job of stored.jobs) {
        if (TERMINAL.has(job.status)) {
          this.records.set(job.actionId, job);
        } else {
          this.records.set(job.actionId, {
            ...job,
            status: "failed",
            error: "interrupted before completion",
          });
          interrupted = true;
        }
      }
      this.cleanAbandonedLeases();
      this.prune();
      if (interrupted) this.persist();
    }
  }

  getFilePath(): string {
    return this.filePath;
  }

  get(actionId: string): LarkVoiceSummaryJob | null {
    this.prune();
    const job = this.records.get(actionId);
    return job ? copyJob(job) : null;
  }

  list(limit = 100): LarkVoiceSummaryJob[] {
    const bounded = z.number().int().min(1).max(100).parse(limit);
    this.prune();
    return [...this.records.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt || a.actionId.localeCompare(b.actionId))
      .slice(0, bounded)
      .map(copyJob);
  }

  onChanged(listener: (job: LarkVoiceSummaryJob) => void): () => void {
    if (this.stopped) return () => {};
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Returns the current persisted fact; never waits for model, TTS or delivery. */
  async begin(input: LarkVoiceSummaryInput): Promise<LarkVoiceSummaryJob> {
    this.admit(input);
    return this.clone(input.binding.actionId);
  }

  /** Idempotent start; reusing an action id returns the persisted job and never re-sends. */
  async start(input: LarkVoiceSummaryInput): Promise<LarkVoiceSummaryJob> {
    return this.admit(input);
  }

  private admit(input: LarkVoiceSummaryInput): Promise<LarkVoiceSummaryJob> {
    if (this.stopped) throw new Error("Lark voice summary service stopped");
    input.guard?.assertActive();
    const binding = BindingSchema.parse(input.binding);
    const actionId = binding.actionId;
    const inflight = this.inflight.get(actionId);
    if (inflight) return inflight;
    this.prune();
    const existing = this.records.get(actionId);
    const retry = input.retry === true && canRetryJob(existing, binding, this.now());
    if (existing) {
      if (existing.status === "unknown") {
        const receipt = input.resolveReceipt?.();
        if (receipt) this.confirmReceipt(existing, receipt);
      }
      if (!retry) return Promise.resolve(this.clone(actionId));
    }
    if (binding.expiresAt !== undefined && this.now() >= binding.expiresAt) {
      throw new Error("Lark voice summary binding expired");
    }
    if (!existing && this.records.size >= this.maxJobs) {
      throw new Error("Lark voice summary limit reached");
    }
    if (!input.prepare && binding.summaryText.length > this.maxSummaryChars) {
      throw new Error("Lark voice summary text exceeds length limit");
    }
    const job: LarkVoiceSummaryJob = {
      actionId,
      binding: retry && existing ? existing.binding : binding,
      status: "registered",
      audioFormat: null,
      audioBytes: null,
      replyTarget: null,
      error: null,
      updatedAt: this.now(),
      operationId: randomUUID(),
    };
    const next = new Map(this.records).set(actionId, job);
    this.persist(next);
    this.records.set(actionId, job);
    const active: ActiveJob = { controller: new AbortController(), cancelled: false };
    this.active.set(actionId, active);
    let resolve!: (job: LarkVoiceSummaryJob) => void;
    let reject!: (error: unknown) => void;
    const task = new Promise<LarkVoiceSummaryJob>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    this.inflight.set(actionId, task);
    const releaseCancellation = this.followCancellation(actionId, input.guard?.signal);
    // Active/inflight ownership is installed before observers can query or cancel.
    this.emit(job);
    void this.run(job, active, input.synthesize, input.upload, input.prepare, input.guard).then(
      resolve,
      reject,
    );
    void task
      .finally(() => {
        releaseCancellation();
        if (this.inflight.get(actionId) === task) this.inflight.delete(actionId);
        this.active.delete(actionId);
      })
      .catch(() => {});
    return task;
  }

  private followCancellation(actionId: string, signal?: AbortSignal): () => void {
    const cancel = () => this.cancel(actionId);
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    return () => signal?.removeEventListener("abort", cancel);
  }

  cancel(actionId: string): LarkVoiceSummaryJob {
    const job = this.records.get(actionId);
    if (!job) throw new Error("Lark voice summary not found");
    const active = this.active.get(actionId);
    if (active) {
      active.cancelled = true;
      active.controller.abort(new Error("Voice job cancelled"));
      active.stream?.destroy();
    }
    if (TERMINAL.has(job.status)) return copyJob(job);
    this.update(actionId, { status: "cancelled" });
    return copyJob(this.records.get(actionId)!);
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.stopped = true;
    this.listeners.clear();
    for (const [actionId, active] of this.active) {
      active.cancelled = true;
      active.controller.abort(new Error("Voice service stopped"));
      active.stream?.destroy();
      if (!TERMINAL.has(this.records.get(actionId)!.status)) {
        // The job also persists cancellation after its local resources settle.
        try {
          this.update(actionId, { status: "cancelled" });
        } catch {
          /* propagated by run */
        }
      }
    }
    this.stopping = Promise.allSettled(this.inflight.values()).then((results) => {
      const failed = results.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
      return undefined;
    });
    return this.stopping;
  }

  private assertOriginalInput(text: string): void {
    if (!text.trim() || text.length > this.maxOriginalChars)
      throw new PreparationFailed("original_input_invalid");
  }

  private async prepareText(
    job: LarkVoiceSummaryJob,
    signal: AbortSignal,
    prepare: LarkVoicePreparation,
    own: (settlement: Promise<unknown>) => void,
  ): Promise<string | null> {
    this.update(job.actionId, { status: "summarizing" });
    signal.throwIfAborted();
    let prepared: string | null;
    try {
      const preparation = prepare(copyJob(job).binding, signal);
      if (prepare.cancellationSettlesResources) own(preparation);
      prepared = await abortable(preparation, signal);
    } catch {
      throw new PreparationFailed("preparation_failed");
    }
    signal.throwIfAborted();
    if (prepared === null) return null;
    if (!prepared.trim() || prepared.length > this.maxSummaryChars)
      throw new PreparationFailed("prepared_output_invalid");
    return prepared.trim();
  }

  private async run(
    job: LarkVoiceSummaryJob,
    active: ActiveJob,
    synthesize: (text: string, signal: AbortSignal) => Promise<LarkVoiceSynthesis | null>,
    upload: (audio: Buffer, format: string, signal: AbortSignal) => Promise<string>,
    prepare?: LarkVoicePreparation,
    guard?: LarkDeliveryGuard,
  ): Promise<LarkVoiceSummaryJob> {
    let tempDir: string | null = null;
    let ownedPreparation: Promise<unknown> | undefined;
    const signal = active.controller.signal;
    const assertActive = () => guard?.assertActive();
    const timer = setTimeout(() => {
      active.controller.abort(new Error("Voice job deadline exceeded"));
      active.stream?.destroy();
    }, this.deadlineMs);
    try {
      assertActive();
      let text = job.binding.summaryText;
      if (prepare) {
        this.assertOriginalInput(text);
        const prepared = await this.prepareText(job, signal, prepare, (settlement) => {
          ownedPreparation = settlement;
        });
        assertActive();
        if (prepared === null) {
          this.update(job.actionId, { status: "unavailable", error: "preparation_unavailable" });
          return this.clone(job.actionId);
        }
        text = prepared;
      }
      signal.throwIfAborted();
      assertActive();
      this.update(job.actionId, { status: "synthesizing" });
      signal.throwIfAborted();
      const pending = synthesize(text, signal);
      void pending.then(
        (late) => {
          if (signal.aborted) late?.stream.destroy();
          return undefined;
        },
        () => {},
      );
      const synthesis = await abortable(pending, signal);
      active.stream = synthesis?.stream;
      signal.throwIfAborted();
      assertActive();
      if (!synthesis) {
        this.update(job.actionId, { status: "unavailable" });
        return this.clone(job.actionId);
      }
      if (!normalizeAudioFormat(synthesis.format)) throw new Error("Unsupported audio format");
      if (RAW_PCM_FORMATS.has(synthesis.format.toLowerCase().split(";")[0].trim())) {
        pcmRate(synthesis.format);
      }
      if (!existsSync(this.encoderPath)) throw new EncoderUnavailable("Voice encoder unavailable");
      tempDir = mkdtempSync(path.join(this.tmpRoot, `lark-voice-${this.leaseOwner.slice(0, 16)}-`));
      writePrivateFileAtomicSync(
        path.join(tempDir, "lease.json"),
        JSON.stringify({
          owner: this.leaseOwner,
          pid: process.pid,
          actionId: job.actionId,
          operationId: job.operationId,
        }),
      );
      const tempFile = path.join(tempDir, "audio");
      await collectToTempFile(synthesis.stream, tempFile, this.maxAudioBytes, signal);
      assertActive();
      const raw = readFileSync(tempFile);
      const input = encoderInput(raw, synthesis.format);
      writeFileSync(tempFile, input.bytes, { mode: 0o600 });
      this.update(job.actionId, { status: "encoding" });
      const audio = await encodeOpus(
        this.encoderPath,
        tempFile,
        input.demuxer,
        this.maxAudioBytes,
        signal,
      );
      signal.throwIfAborted();
      assertActive();
      // Once this durable intent exists, no failure/cancel path can authorize a replay.
      this.update(job.actionId, {
        status: "unknown",
        audioFormat: "opus",
        audioBytes: audio.length,
      });
      signal.throwIfAborted();
      assertActive();
      const remote = upload(audio, "opus", signal);
      void remote.then(
        (receipt) => {
          if (signal.aborted && receipt) {
            try {
              this.confirmReceipt(job, receipt);
            } catch {
              /* durable unknown remains pinned */
            }
          }
          return undefined;
        },
        () => {},
      );
      const replyTarget = await abortable(remote, signal);
      assertActive();
      if (!replyTarget) throw new Error("Voice delivery receipt missing");
      this.confirmReceipt(job, replyTarget);
      return this.clone(job.actionId);
    } catch (error) {
      if (this.records.get(job.actionId)?.status === "unknown") {
        if (!signal.aborted) {
          // Propagate a local receipt persistence failure, not false delivered.
          if (error instanceof PersistenceError) throw error;
        }
        return this.clone(job.actionId);
      }
      let status: LarkVoiceSummaryStatus = "failed";
      if (error instanceof EncoderUnavailable) status = "unavailable";
      if (active.cancelled) status = "cancelled";
      this.update(job.actionId, {
        status,
        error: error instanceof Error ? error.message : "Voice job failed",
      });
      return this.clone(job.actionId);
    } finally {
      clearTimeout(timer);
      active.stream?.destroy();
      if (tempDir) rmSync(tempDir, { recursive: true, force: true });
      if (ownedPreparation) await Promise.allSettled([ownedPreparation]);
    }
  }

  private update(
    actionId: string,
    patch: Partial<
      Pick<LarkVoiceSummaryJob, "status" | "audioFormat" | "audioBytes" | "replyTarget" | "error">
    >,
  ): void {
    const job = this.records.get(actionId);
    if (!job) return;
    if (TERMINAL.has(job.status)) return;
    const replacement = { ...job, ...patch, updatedAt: this.now() };
    this.persist(new Map(this.records).set(actionId, replacement));
    this.records.set(actionId, replacement);
    this.emit(replacement);
  }

  private confirmReceipt(operation: LarkVoiceSummaryJob, replyTarget: string): void {
    const job = this.records.get(operation.actionId);
    if (!job || job.operationId !== operation.operationId || job.status !== "unknown") return;
    const confirmed = { ...job, status: "delivered" as const, replyTarget, updatedAt: this.now() };
    this.persist(new Map(this.records).set(job.actionId, confirmed));
    this.records.set(job.actionId, confirmed);
    this.emit(confirmed);
  }

  private emit(job: LarkVoiceSummaryJob): void {
    if (this.stopped) return;
    for (const listener of this.listeners) {
      try {
        listener(copyJob(job));
      } catch {
        /* Observers cannot change durable facts. */
      }
    }
  }

  private prune(): void {
    const next = new Map(this.records);
    for (const [id, job] of next) {
      if (
        !this.active.has(id) &&
        TERMINAL.has(job.status) &&
        job.status !== "unknown" &&
        job.binding.expiresAt !== undefined &&
        this.now() >= job.binding.expiresAt &&
        this.now() - job.updatedAt >= this.retentionMs
      )
        next.delete(id);
    }
    if (next.size !== this.records.size) {
      this.persist(next);
      this.records.clear();
      for (const [id, job] of next) this.records.set(id, job);
    }
  }

  private cleanAbandonedLeases(): void {
    if (!existsSync(this.tmpRoot)) return;
    for (const name of readdirSync(this.tmpRoot)) {
      if (!name.startsWith(`lark-voice-${this.leaseOwner.slice(0, 16)}-`)) continue;
      const directory = path.join(this.tmpRoot, name);
      try {
        const stat = lstatSync(directory);
        const marker = path.join(directory, "lease.json");
        const markerStat = lstatSync(marker);
        // lstat file/directory predicates exclude symlinks without following them.
        if (
          !stat.isDirectory() ||
          stat.uid !== process.getuid?.() ||
          (stat.mode & 0o777) !== 0o700 ||
          !markerStat.isFile() ||
          markerStat.uid !== stat.uid ||
          (markerStat.mode & 0o777) !== 0o600
        )
          continue;
        const lease = JSON.parse(readFileSync(marker, "utf8")) as {
          owner: string;
          pid: number;
          actionId: string;
          operationId: string;
        };
        if (
          lease.owner !== this.leaseOwner ||
          !Number.isInteger(lease.pid) ||
          lease.pid <= 0 ||
          !lease.operationId ||
          this.records.get(lease.actionId)?.operationId !== lease.operationId
        )
          continue;
        try {
          process.kill(lease.pid, 0);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ESRCH") {
            rmSync(directory, { recursive: true, force: true });
          }
        }
      } catch {
        /* Unproven resources are not ours to remove. */
      }
    }
  }

  private clone(actionId: string): LarkVoiceSummaryJob {
    return copyJob(this.records.get(actionId)!);
  }

  private persist(records = this.records): void {
    try {
      writePrivateFileAtomicSync(
        this.filePath,
        JSON.stringify({ version: 1, jobs: [...records.values()] }),
      );
    } catch {
      throw new PersistenceError("Voice ledger persistence failed");
    }
  }
}

class PersistenceError extends Error {}
