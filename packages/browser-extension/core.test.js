import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { CaptureQueue, cleanUrl } from "./core.js";

function storage() {
  let data;
  return {
    async get() {
      return structuredClone(data);
    },
    async set(value) {
      data = structuredClone(value);
    },
  };
}
const draft = (id) => ({
  id,
  url: "https://example.com/article?secret=yes#fragment",
  title: "Article",
  quote: "selection",
  note: "annotation",
  createdAt: 1,
});

test("pairing verifies the parent identity; failed uploads persist a frozen batch across worker restart", async () => {
  let fail = true;
  const requests = [];
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, "Bearer parent-offer");
    res.setHeader("Content-Type", "application/json");
    if (req.url.endsWith("/identity"))
      return res.end(
        JSON.stringify({
          ownerId: "owner",
          scopeId: "personal",
          capability: "connector_browser_v1",
        }),
      );
    let body = "";
    for await (const chunk of req) body += chunk;
    const batch = JSON.parse(body);
    requests.push(batch);
    if (fail) {
      res.writeHead(503);
      return res.end(JSON.stringify({ error: "Inbox unavailable" }));
    }
    res.end(
      JSON.stringify({
        batchId: batch.batchId,
        status: "committed",
        draftIds: batch.drafts.map((d) => d.id),
        committedAt: 2,
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}`,
    disk = storage();
  try {
    let queue = new CaptureQueue(disk);
    await assert.rejects(queue.pair("https://remote.example", "parent-offer"), /loopback/);
    await queue.pair(endpoint, "parent-offer");
    await queue.add(draft("one"));
    await assert.rejects(queue.flush(), /503/);
    assert.equal((await queue.status()).drafts.length, 1);
    queue = new CaptureQueue(disk);
    await assert.rejects(queue.remove("one"), /frozen/);
    fail = false;
    const receipt = await queue.flush();
    assert.deepEqual(requests[1], requests[0]);
    assert.equal(receipt.status, "committed");
    assert.equal((await queue.status()).drafts.length, 0);
    assert.equal(JSON.stringify(await queue.status()).includes("parent-offer"), false);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("bounded batches and mismatched receipts never discard drafts", async () => {
  const disk = storage();
  const queue = new CaptureQueue(disk, async (url, request) => {
    if (url.endsWith("/identity"))
      return Response.json({ ownerId: "o", scopeId: "s", capability: "connector_browser_v1" });
    const batch = JSON.parse(request.body);
    assert.equal(batch.drafts.length, 20);
    return Response.json({
      batchId: batch.batchId,
      status: "committed",
      draftIds: ["wrong"],
      committedAt: 3,
    });
  });
  await queue.pair("http://localhost:6767", "token");
  for (let i = 0; i < 21; i++) await queue.add(draft(String(i)));
  await assert.rejects(queue.flush(), /receipt/);
  assert.equal((await queue.status()).drafts.length, 21);
  await queue.unpair();
  await assert.rejects(queue.flush(), /pair/);
  assert.equal((await queue.status()).drafts.length, 21);
  assert.equal(cleanUrl("https://user:pass@example.com/p?q=x#y"), "https://example.com/p");
});
