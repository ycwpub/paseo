import { once } from "node:events";
import { createServer } from "node:http";
import pino from "pino";
import { expect, it, vi } from "vitest";
import { OpenAITTS } from "./tts.js";

it("cancels the real OpenAI SDK HTTP request against an offline loopback fixture", async () => {
  let requests = 0;
  let received = false;
  let responseClosed = false;
  const server = createServer((request, response) => {
    requests++;
    request.resume();
    request.on("end", () => {
      received = true;
    });
    response.on("close", () => {
      responseClosed = true;
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture failed to bind");
  const controller = new AbortController();
  const tts = new OpenAITTS(
    {
      apiKey: "offline-fixture",
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
    },
    pino({ level: "silent" }),
  );
  const task = tts.synthesizeSpeech("offline fixture", controller.signal).then(
    () => "resolved",
    () => "rejected",
  );
  try {
    await vi.waitFor(() => expect(received).toBe(true));
    controller.abort(new Error("cancel offline SDK"));
    expect(await task).toBe("rejected");
    await vi.waitFor(() => expect(responseClosed).toBe(true));
    expect(requests).toBe(1);
  } finally {
    controller.abort();
    server.closeAllConnections();
    const closed = once(server, "close");
    server.close();
    await closed;
    await task;
    expect(server.listening).toBe(false);
    console.log(
      JSON.stringify({
        fixtureWorkerPid: process.pid,
        fixture: "openai-loopback",
        requests,
        responseClosed,
        listening: server.listening,
      }),
    );
  }
});
