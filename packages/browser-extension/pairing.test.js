import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { CaptureQueue } from "./core.js";

test("parent QR flow persists private challenge, requires capability proof, and fences expiry/denial", async () => {
  let data,
    state = "confirm",
    proof = false,
    expired = false;
  const seen = [];
  const server = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.url.endsWith("/start"))
      return res.end(
        JSON.stringify({
          id: "public-id",
          secret: "private-challenge",
          expiresAt: Date.now() + (expired ? -1 : 60000),
          authorizationUrl: "https://parent.example/authorize?request=public-id",
          qr: { rows: ["10", "01"] },
        }),
      );
    if (req.url.endsWith("/identity")) {
      assert.equal(req.headers.authorization, "Bearer approved-token");
      return res.end(
        JSON.stringify({
          ownerId: "owner",
          scopeId: "scope",
          capability: proof ? "connector_browser_v1" : "wrong",
        }),
      );
    }
    seen.push(JSON.parse(body));
    res.end(JSON.stringify(state === "approved" ? { state, token: "approved-token" } : { state }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  const storage = {
    get: async () => structuredClone(data),
    set: async (value) => {
      data = structuredClone(value);
    },
  };
  try {
    let queue = new CaptureQueue(storage);
    const challenge = await queue.startPairing(endpoint);
    assert.ok(challenge.qr.rows.length);
    assert.ok(!JSON.stringify(challenge).includes("private-challenge"));
    queue = new CaptureQueue(storage);
    assert.equal((await queue.pollPairing()).state, "confirm");
    await assert.rejects(queue.confirmPairing("nope"), /number/i);
    state = "approved";
    await assert.rejects(queue.confirmPairing("123456"), /capability/);
    assert.equal((await queue.status()).pairing, null);
    proof = true;
    await queue.confirmPairing("123456");
    const status = await queue.status();
    assert.equal(status.pairing.ownerId, "owner");
    assert.ok(!JSON.stringify(status).includes("approved-token"));
    assert.equal(seen.at(-1).secret, "private-challenge");
    await queue.startPairing(endpoint);
    state = "denied";
    assert.equal((await queue.pollPairing()).state, "denied");
    await assert.rejects(queue.pollPairing(), /challenge/i);
    expired = true;
    await assert.rejects(queue.startPairing(endpoint), /expired/i);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
