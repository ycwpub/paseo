import { createServer } from "node:http";
import express from "express";
import { expect, test } from "vitest";
import { createConnectorHttpRouter, type BrowserCaptureService } from "./browser-http.js";

test("pairing delegates parent challenges without minting credentials and rejects foreign origins/malformed proofs", async () => {
  const calls: unknown[] = [];
  let invalid = false;
  const app = express();
  app.use(
    createConnectorHttpRouter({
      captures: {} as BrowserCaptureService,
      authenticate: () => null,
      isAuthorized: () => false,
      allowedOrigins: ["chrome-extension://paired"],
      pairing: {
        start: async (_request, input) => {
          calls.push(input);
          return {
            id: "public",
            secret: "private",
            expiresAt: Date.now() + 60000,
            authorizationUrl: "https://parent.example/authorize?request=public",
            qr: { rows: ["10", "01"] },
          };
        },
        poll: async (_request, input) => {
          calls.push(input);
          return { state: "confirm" };
        },
        confirm: async (_request, input) => {
          calls.push(input);
          return invalid ? { state: "approved" } : { state: "approved", token: "parent-token" };
        },
      },
    }),
  );
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/connector-runtime/browser`;
  const post = (action: string, value: unknown, origin = "chrome-extension://paired") =>
    fetch(`${base}/pairing/${action}`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(value),
    });
  try {
    expect((await post("start", { name: "Capture" }, "https://evil.example")).status).toBe(403);
    expect(calls).toHaveLength(0);
    expect((await post("start", { name: "Capture", ownerId: "forged" })).status).toBe(400);
    const challenge = await (await post("start", { name: "Capture" })).json();
    expect(challenge.secret).toBe("private");
    expect((await post("poll", { id: "public", secret: "private" })).status).toBe(200);
    expect((await post("confirm", { id: "public", secret: "private", number: "bad" })).status).toBe(
      400,
    );
    expect(
      await (await post("confirm", { id: "public", secret: "private", number: "123456" })).json(),
    ).toEqual({ state: "approved", token: "parent-token" });
    invalid = true;
    expect(
      (await post("confirm", { id: "public", secret: "private", number: "123456" })).status,
    ).toBe(503);
    expect((await fetch(`${base}/identity`)).status).toBe(401);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
