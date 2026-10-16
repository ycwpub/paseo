import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createAgentShareHttpResponse } from "./agent-share-routes.js";
import { AgentShareStore } from "./agent-share-store.js";

function createStore() {
  const store = new AgentShareStore({
    directory: mkdtempSync(path.join(tmpdir(), "paseo-agent-share-route-")),
    idFactory: () => "shr_abcdefghijklmnopqrstuvwxyzABCDEFG1234567890",
  });
  const snapshot = store.create({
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
  it("returns a read-only HTML document with restrictive headers", () => {
    const { snapshot, store } = createStore();
    const response = createAgentShareHttpResponse(store, snapshot.id, "html");
    expect(response.status).toBe(200);
    expect(response.headers["Content-Type"]).toContain("text/html");
    expect(response.headers["Content-Security-Policy"]).toContain("default-src 'none'");
    expect(response.headers["X-Robots-Tag"]).toBe("noindex, nofollow, noarchive");
    expect(response.body).toContain("完成 &lt;检查&gt;");
  });

  it("returns a downloadable SVG long image", () => {
    const { snapshot, store } = createStore();
    const response = createAgentShareHttpResponse(store, snapshot.id, "image");
    expect(response.status).toBe(200);
    expect(response.headers["Content-Type"]).toContain("image/svg+xml");
    expect(response.headers["Content-Disposition"]).toContain(".svg");
    expect(response.body).toMatch(/^<svg /);
  });

  it("returns 404 for missing and invalid share IDs", () => {
    const { store } = createStore();
    expect(createAgentShareHttpResponse(store, "shr_missing", "html").status).toBe(404);
    expect(createAgentShareHttpResponse(store, "../config", "image").status).toBe(404);
  });
});
