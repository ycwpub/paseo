import pino from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";

const { openAiConstructorOptionsMock, speechCreateMock } = vi.hoisted(() => ({
  openAiConstructorOptionsMock: vi.fn(),
  speechCreateMock: vi.fn(),
}));

vi.mock("openai", () => ({
  OpenAI: vi.fn(function OpenAI(options: unknown) {
    openAiConstructorOptionsMock(options);
    return {
      audio: {
        speech: {
          create: speechCreateMock,
        },
      },
    };
  }),
}));

import { OpenAITTS } from "./tts.js";

describe("OpenAITTS", () => {
  afterEach(() => {
    openAiConstructorOptionsMock.mockReset();
    speechCreateMock.mockReset();
  });

  test("passes configured baseUrl to the OpenAI client", () => {
    const provider = new OpenAITTS(
      { apiKey: "sk-test", baseUrl: "https://speech.example.com/v1" },
      pino({ level: "silent" }),
    );

    expect(provider.getConfig().baseUrl).toBe("https://speech.example.com/v1");
    expect(openAiConstructorOptionsMock).toHaveBeenCalledWith({
      apiKey: "sk-test",
      baseURL: "https://speech.example.com/v1",
    });
  });

  test("forwards cancellation to the SDK request and disables abort retries", async () => {
    const controller = new AbortController();
    speechCreateMock.mockImplementation(async (_input, options) => {
      expect(options?.signal).toBe(controller.signal);
      controller.abort(new Error("offline abort"));
      throw controller.signal.reason;
    });
    const provider = new OpenAITTS({ apiKey: "offline-fixture" }, pino({ level: "silent" }));
    await expect(provider.synthesizeSpeech("test", controller.signal)).rejects.toThrow();
    expect(speechCreateMock).toHaveBeenCalledOnce();
    expect(speechCreateMock.mock.calls[0][1]).toEqual({
      signal: controller.signal,
      maxRetries: 0,
    });
  });
});
