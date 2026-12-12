import { createServer } from "node:http";
import { expect, test, vi } from "vitest";
import { createWorkbenchIngress } from "./workbench-ingress.js";

test("native ingress forwards exact raw bytes and preserves admission error status", async () => {
  const invoke = vi.fn(async (_plugin: string, _method: string, input: unknown) => {
    if ((input as { sourceId: string }).sourceId === "bad")
      throw new Error("INVALID_SIGNATURE: denied");
    return {
      ok: true,
      statusCode: 202,
      result: { duplicate: false, accepted: true, eventId: "one" },
    };
  });
  const handler = createWorkbenchIngress(invoke);
  const server = createServer((req, res) => {
    void handler(req, res).then((handled) => {
      if (!handled) {
        res.statusCode = 404;
        res.end();
      }
      return handled;
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no address");
  const url = `http://127.0.0.1:${address.port}/api/sources/one/events`;
  const body = '{ "test": true }\n';
  try {
    expect(
      (
        await fetch(url, {
          method: "POST",
          body,
          headers: { "x-agentdock-signature": "sha256=test" },
        })
      ).status,
    ).toBe(202);
    expect(invoke.mock.calls[0]?.[2]).toMatchObject({ sourceId: "one", body });
    expect((await fetch(url.replace("/one/", "/bad/"), { method: "POST", body })).status).toBe(401);
    expect((await fetch(url)).status).toBe(405);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
