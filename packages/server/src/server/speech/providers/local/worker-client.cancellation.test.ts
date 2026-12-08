import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter, getEventListeners, once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { describe, expect, it } from "vitest";
import {
  LocalSpeechWorkerClient,
  WorkerBackedSpeechToTextProvider,
  WorkerBackedTextToSpeechProvider,
} from "./worker-client.js";
import { LarkConversationTransport } from "../../../channels/lark/lark-conversation-transport.js";
import type { StoredLarkChannelConfig } from "../../../channels/lark/lark-channel-store.js";

const logger = pino({ level: "silent" });
const script = `
process.on("SIGTERM", () => {});
process.on("message", m => {
  if (m.type === "tts.synthesize" && m.text === "hold") {
    process.send({ type: "fixture.started" }, () => { while (true) {} });
    return;
  }
  process.send({
    type: "response", requestId: m.requestId, ok: true,
    result: m.type === "tts.synthesize"
      ? { audio: new Uint8Array([1, 0]), format: "pcm;rate=24000" }
      : { requiredSampleRate: 16000 }
  });
});
`;
function fixture(requestTimeoutMs = 2000) {
  const children: ChildProcess[] = [];
  const started: Promise<unknown>[] = [];
  const client = new LocalSpeechWorkerClient({
    config: {
      modelsDir: "/nonexistent/offline-models",
      voiceSttModel: "parakeet-tdt-0.6b-v2-int8",
      dictationSttModel: "parakeet-tdt-0.6b-v2-int8",
      voiceTtsModel: "kokoro-en-v0_19",
    },
    logger,
    requestTimeoutMs,
    forkWorker: () => {
      const child = spawn(process.execPath, ["-e", script], {
        serialization: "advanced",
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      });
      children.push(child);
      console.log(JSON.stringify({ fixtureSpawn: child.pid }));
      child.on("close", (code, signal) =>
        console.log(JSON.stringify({ fixtureClose: child.pid, code, signal })),
      );
      child.on("message", (m) =>
        console.log(
          JSON.stringify({ fixtureMessage: child.pid, type: (m as { type?: string }).type }),
        ),
      );
      started.push(
        new Promise((resolve) => {
          child.on("message", (m) => {
            if ((m as { type?: string }).type === "fixture.started") resolve(m);
          });
        }),
      );
      return child;
    },
  });
  const tts = new WorkerBackedTextToSpeechProvider(client);
  const teardown = async () => {
    console.log(
      JSON.stringify({
        teardown: children.map((c) => ({ pid: c.pid, exit: c.exitCode, signal: c.signalCode })),
      }),
    );
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const closed = once(child, "close");
      process.kill(child.pid!, "SIGKILL");
      await closed;
    }
    await client.shutdown();
    for (const child of children) {
      let proof = "LIVE";
      try {
        process.kill(child.pid!, 0);
      } catch (e) {
        proof = (e as NodeJS.ErrnoException).code!;
      }
      console.log(
        JSON.stringify({ fixturePid: child.pid, exitProof: proof, connected: child.connected }),
      );
      expect(proof).toBe("ESRCH");
    }
  };
  return { client, tts, children, started, teardown };
}
async function guarded<T>(
  task: Promise<T> | undefined,
  ms: number,
  timeoutValue?: string,
): Promise<T | string | undefined> {
  let timer!: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      task,
      new Promise<string>((resolve, reject) => {
        timer = setTimeout(() => {
          if (timeoutValue !== undefined) resolve(timeoutValue);
          else reject(new Error("fixture did not start"));
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

describe("Local TTS owned cancellation", () => {
  it("joins the actual owned TTS in formal voice close rather than only the service race", async () => {
    const h = fixture();
    const dir = mkdtempSync(path.join(tmpdir(), "b14-owned-voice-"));
    const config = { appId: "app" } as StoredLarkChannelConfig;
    const transport = new LarkConversationTransport({
      adapter: { startEvents: async () => ({ close() {} }) },
      agentManager: { subscribe: () => () => {}, getPendingPermissions: () => [] } as never,
      logger,
      receiptsPath: path.join(dir, "receipts.json"),
      voiceSummariesPath: path.join(dir, "voice.json"),
      resolveBindings: () => [],
      resolveTts: () => h.tts,
    });
    const task = transport.publishVoiceSummary(
      {
        config,
        botId: "bot",
        appId: "app",
        chatId: "chat",
        agentId: "agent",
        userOpenId: "user",
      },
      {
        actionId: "owned",
        answerId: "answer",
        operator: { principal: "user", unionId: null, openId: "user" },
        revision: 0,
        summaryText: "hold",
      },
    );
    try {
      await guarded(h.started[0], 500);
      await transport.close();
      let proof = "LIVE";
      try {
        process.kill(h.children[0].pid!, 0);
      } catch (e) {
        proof = (e as NodeJS.ErrnoException).code!;
      }
      expect(proof).toBe("ESRCH");
      expect(h.children[0].connected).toBe(false);
      expect((await task)?.status).toBe("cancelled");
      expect(h.children).toHaveLength(1);
    } finally {
      await transport.close();
      await h.teardown();
      await task;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reclaims timeout resources and rejects stopped or pre-aborted tasks without another fork", async () => {
    const h = fixture(150);
    const controller = new AbortController();
    const task = h.tts.synthesizeSpeech("hold", controller.signal).catch((e: Error) => e);
    try {
      await guarded(h.started[0], 500);
      expect(await task).toMatchObject({ message: expect.stringContaining("timed out") });
      expect(() => process.kill(h.children[0].pid!, 0)).toThrow(
        expect.objectContaining({ code: "ESRCH" }),
      );
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
      controller.abort(new Error("pre-aborted"));
      await expect(h.tts.synthesizeSpeech("never", controller.signal)).rejects.toThrow(
        "pre-aborted",
      );
      await h.client.shutdown();
      await h.client.shutdown();
      await expect(h.tts.synthesizeSpeech("never")).rejects.toThrow("shut down");
      expect(h.children).toHaveLength(1);
    } finally {
      await h.teardown();
      await task;
    }
  });
  it("reclaims a native-blocked TTS before settling, preserves STT, and isolates the next TTS", async () => {
    const h = fixture();
    const session = new WorkerBackedSpeechToTextProvider(h.client, "voiceStt").createSession({
      logger,
    });
    const signal = new AbortController();
    let task: Promise<unknown> | undefined;
    let next: Promise<unknown> | undefined;
    try {
      await session.connect();
      const stt = h.children[0];
      task = h.tts.synthesizeSpeech("hold", signal.signal).catch((e: Error) => e);
      await guarded(h.started[h.started.length - 1], 500);
      const owned = h.children[h.children.length - 1];
      next = h.tts.synthesizeSpeech("next").catch((e: Error) => e);
      signal.abort(new Error("cancel owned TTS"));
      const result = await guarded(task, 500, "still pending");
      let proof = "LIVE";
      try {
        process.kill(owned.pid!, 0);
      } catch (e) {
        proof = (e as NodeJS.ErrnoException).code!;
      }
      expect({
        result: result instanceof Error ? result.message : result,
        proof,
        isolated: owned !== stt,
      }).toEqual({ result: "cancel owned TTS", proof: "ESRCH", isolated: true });
      expect(stt.connected).toBe(true);
      expect(getEventListeners(signal.signal, "abort")).toHaveLength(0);
      await h.client.createSession("vad", new EventEmitter());
      const audio = await next;
      if (audio instanceof Error || !audio || typeof audio !== "object" || !("stream" in audio))
        throw new Error("next TTS did not complete");
      (audio.stream as { destroy(): void }).destroy();
      if (!("format" in audio)) throw new Error("next TTS missing format");
      expect(audio.format).toBe("pcm;rate=24000");
      expect(h.children).toHaveLength(3);
      session.close();
    } finally {
      await h.teardown();
      await task;
      await next;
    }
  });

  it("cancels waiting TTS without starting another worker and caps the lane", async () => {
    const h = fixture();
    const active = new AbortController();
    const queued = new AbortController();
    const tasks: Promise<unknown>[] = [];
    try {
      tasks.push(h.tts.synthesizeSpeech("hold", active.signal).catch((e: Error) => e));
      await guarded(h.started[0], 500);
      const waiting = h.tts.synthesizeSpeech("queued", queued.signal).catch((e: Error) => e);
      tasks.push(waiting);
      queued.abort(new Error("cancel queued"));
      expect(await guarded(waiting, 200, "still pending")).toMatchObject({
        message: "cancel queued",
      });
      expect(h.children).toHaveLength(1);
      for (let i = 0; i < 16; i++)
        tasks.push(h.tts.synthesizeSpeech("later").catch((e: Error) => e));
      const excess = await h.tts.synthesizeSpeech("excess").catch((e: Error) => e);
      expect(excess).toMatchObject({ message: expect.stringContaining("limit") });
      expect(h.children).toHaveLength(1);
      await h.client.shutdown();
      const outcomes = await Promise.all(tasks);
      expect(outcomes.every((outcome) => outcome instanceof Error)).toBe(true);
      expect(() => process.kill(h.children[0].pid!, 0)).toThrow(
        expect.objectContaining({ code: "ESRCH" }),
      );
      expect(h.children).toHaveLength(1);
    } finally {
      await h.teardown();
      await Promise.all(tasks);
    }
  });
});
