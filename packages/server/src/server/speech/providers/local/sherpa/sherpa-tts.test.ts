import { describe, expect, it, vi, beforeEach } from "vitest";
import pino from "pino";

const generate = vi.fn();
const free = vi.fn();
const metadata = vi.hoisted(() => ({ nativeRate: undefined as unknown }));

vi.mock("node:fs", () => ({
  existsSync: vi.fn(() => true),
}));

vi.mock("./sherpa-onnx-node-loader.js", () => ({
  loadSherpaOnnxNode: () => ({
    OfflineTts: class {
      public readonly sampleRate = metadata.nativeRate;

      generate = generate;
      free = free;
    },
  }),
}));

describe("SherpaOnnxTTS", () => {
  beforeEach(() => {
    generate.mockReset();
    free.mockReset();
    metadata.nativeRate = 24000;
  });

  it("disables external buffers when calling sherpa generate", async () => {
    generate.mockReturnValue({
      samples: Float32Array.from([0, 0.5, -0.5, 0.25]),
      sampleRate: 24000,
    });

    const { SherpaOnnxTTS } = await import("./sherpa-tts.js");
    const tts = new SherpaOnnxTTS(
      {
        preset: "kokoro-en-v0_19",
        modelDir: "/tmp/fake-model",
      },
      pino({ level: "silent" }),
    );

    const result = await tts.synthesizeSpeech("hello");

    expect(generate).toHaveBeenCalledWith({
      text: "hello",
      sid: 0,
      speed: 1,
      enableExternalBuffer: false,
    });
    expect(result.format).toBe("pcm;rate=24000");
  });

  it.each([8000, 16000, 22050, 24000, 44100, 48000, 96000, 192000])(
    "native metadata contract preserves PCM bytes and rate %i",
    async (rate) => {
      metadata.nativeRate = rate;
      const samples = Float32Array.from([0, 0.5, -0.5, 0.25]);
      generate.mockReturnValue({ samples, sampleRate: rate });
      const { SherpaOnnxTTS } = await import("./sherpa-tts.js");
      const tts = new SherpaOnnxTTS(
        { preset: "kokoro-en-v0_19", modelDir: "/tmp/fake-model" },
        pino({ level: "silent" }),
      );
      const result = await tts.synthesizeSpeech("hello");
      samples.fill(1);
      const chunks: Buffer[] = [];
      for await (const chunk of result.stream) chunks.push(Buffer.from(chunk));
      expect(result.format).toBe(`pcm;rate=${rate}`);
      expect(Buffer.concat(chunks)).toEqual(Buffer.from([0, 0, 0, 64, 1, 192, 0, 32]));
      expect(chunks.every((chunk) => chunk.length <= Math.round(rate * 0.05) * 2)).toBe(true);
      expect(generate.mock.calls[0][0].enableExternalBuffer).toBe(false);
    },
  );

  it.each(["generated", "native"] as const)(
    "native metadata contract accepts only %s source",
    async (source) => {
      metadata.nativeRate = source === "native" ? 16000 : undefined;
      generate.mockReturnValue({
        samples: [0, 0.5],
        ...(source === "generated" ? { sampleRate: 16000 } : {}),
      });
      const { SherpaOnnxTTS } = await import("./sherpa-tts.js");
      const tts = new SherpaOnnxTTS(
        { preset: "kokoro-en-v0_19", modelDir: "/tmp/fake-model" },
        pino({ level: "silent" }),
      );
      expect((await tts.synthesizeSpeech("hello")).format).toBe("pcm;rate=16000");
    },
  );

  const invalidRates = [
    null,
    NaN,
    Infinity,
    -Infinity,
    0,
    -1,
    7999,
    192001,
    24000.5,
    "24000",
    Number.MAX_SAFE_INTEGER + 1,
  ];
  it.each(
    ["generated", "native"].flatMap((source) => invalidRates.map((rate) => ({ source, rate }))),
  )("native metadata contract rejects invalid $source rate $rate", async ({ source, rate }) => {
    metadata.nativeRate = source === "native" ? rate : 24000;
    generate.mockReturnValue({
      samples: [0],
      sampleRate: source === "generated" ? rate : 24000,
    });
    const { SherpaOnnxTTS } = await import("./sherpa-tts.js");
    const tts = new SherpaOnnxTTS(
      { preset: "kokoro-en-v0_19", modelDir: "/tmp/fake-model" },
      pino({ level: "silent" }),
    );
    await expect(tts.synthesizeSpeech("hello")).rejects.toThrow(/sample rate/i);
  });

  it.each(["missing", "conflicting"] as const)(
    "native metadata contract rejects %s sources",
    async (mode) => {
      metadata.nativeRate = mode === "missing" ? undefined : 16000;
      generate.mockReturnValue({
        samples: [0],
        ...(mode === "conflicting" ? { sampleRate: 24000 } : {}),
      });
      const { SherpaOnnxTTS } = await import("./sherpa-tts.js");
      const tts = new SherpaOnnxTTS(
        { preset: "kokoro-en-v0_19", modelDir: "/tmp/fake-model" },
        pino({ level: "silent" }),
      );
      await expect(tts.synthesizeSpeech("hello")).rejects.toThrow(/sample rate/i);
    },
  );
});
