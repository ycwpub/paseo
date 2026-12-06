import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createAgentShareHttpResponse } from "./agent-share-routes.js";
import { AgentShareStore } from "./agent-share-store.js";

async function createStore() {
  const store = new AgentShareStore({
    directory: mkdtempSync(path.join(tmpdir(), "paseo-agent-share-route-")),
    idFactory: () => "shr_abcdefghijklmnopqrstuvwxyzABCDEFG1234567890",
  });
  const snapshot = await store.create({
    agentId: "agent-1",
    title: "排查会话",
    messages: [
      {
        role: "assistant",
        text: "完成 <检查>",
        timestamp: "2026-10-17T00:00:00.000Z",
      },
    ],
  });
  return { snapshot, store };
}

describe("Agent share HTTP routes", () => {
  it("returns a read-only HTML document with restrictive headers", async () => {
    const { snapshot, store } = await createStore();
    const response = await createAgentShareHttpResponse(store, snapshot.id, "html");
    expect(response.status).toBe(200);
    expect(response.headers["Content-Type"]).toContain("text/html");
    expect(response.headers["Content-Security-Policy"]).toContain("default-src 'none'");
    expect(response.headers["X-Robots-Tag"]).toBe("noindex, nofollow, noarchive");
    expect(response.body).toContain("完成 &lt;检查&gt;");
  });

  it("returns a real PNG long image", async () => {
    const { snapshot, store } = await createStore();
    const response = await createAgentShareHttpResponse(store, snapshot.id, "image");
    expect(response.status).toBe(200);
    expect(response.headers["Content-Type"]).toBe("image/png");
    expect(response.headers["Access-Control-Allow-Origin"]).toBe("*");
    expect(response.headers["Content-Disposition"]).toContain(".png");
    expect(Buffer.isBuffer(response.body)).toBe(true);
    expect((response.body as Buffer).subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  });

  it("scales oversized PNG long images below Sharp's dimension limit", async () => {
    const store = new AgentShareStore({
      directory: mkdtempSync(path.join(tmpdir(), "paseo-agent-share-large-route-")),
      idFactory: () => "shr_abcdefghijklmnopqrstuvwxyzABCDEFG1234567890",
    });
    const snapshot = await store.create({
      agentId: "agent-large",
      title: "超长会话",
      messages: Array.from({ length: 2_000 }, (_, index) => ({
        role: index % 2 === 0 ? "user" : "assistant",
        text: `消息 ${index + 1}`,
        timestamp: "2026-10-17T00:00:00.000Z",
      })) as Array<{
        role: "user" | "assistant";
        text: string;
        timestamp: string;
      }>,
    });
    const response = await createAgentShareHttpResponse(store, snapshot.id, "image");
    expect(response.status).toBe(200);
    expect(Buffer.isBuffer(response.body)).toBe(true);
    expect((response.body as Buffer).subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  });

  it("returns 404 for missing and invalid share IDs", async () => {
    const { store } = await createStore();
    const html = await createAgentShareHttpResponse(store, "shr_missing", "html");
    expect(html.status).toBe(404);
    expect(html.headers["Content-Type"]).toContain("text/html");
    expect(html.body).toContain("分享已被撤销");

    const image = await createAgentShareHttpResponse(store, "../config", "image");
    expect(image.status).toBe(404);
    expect(image.headers["Content-Type"]).toContain("text/plain");
    expect(image.body).toBe("分享已被撤销");
  });
});
