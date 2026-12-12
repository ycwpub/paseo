import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { AgentShareStore } from "./agent-share-store.js";
import { AgentShareService } from "./agent-share-service.js";
import { createAgentShareHttpResponse } from "./agent-share-routes.js";

test("selected PNG shares preserve masks without exporting unselected timeline and revoke normally", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-custom-share-"));
  const imageBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ioAAAAASUVORK5CYII=";
  const store = new AgentShareStore({ directory });
  const readTimeline = vi.fn(async () => []);
  const service = new AgentShareService({
    store,
    agentSource: {
      getAgent: (id) => ({ id, config: { title: "unselected-secret" } }),
      getTimelineRows: readTimeline,
    },
    getBaseUrl: () => "http://127.0.0.1:7000",
  });
  try {
    const share = await service.create("agent", {
      imageBase64,
      title: "已遮盖",
      messages: [{ role: "assistant", text: "[已遮盖]", timestamp: "2026-12-12" }],
    });
    expect(readTimeline).not.toHaveBeenCalled();
    const reloaded = new AgentShareStore({ directory });
    const image = await createAgentShareHttpResponse(reloaded, share.shareId, "image");
    expect(image.body).toEqual(Buffer.from(imageBase64, "base64"));
    expect(
      String((await createAgentShareHttpResponse(reloaded, share.shareId, "html")).body),
    ).not.toContain("unselected-secret");
    expect(await service.delete(share.shareId)).toBe(true);
    expect((await createAgentShareHttpResponse(reloaded, share.shareId, "image")).status).toBe(404);
    await expect(service.create("agent", { imageBase64: "bad", messages: [] })).rejects.toThrow(
      "PNG",
    );
    await expect(service.create("agent", { imageBase64 })).rejects.toThrow("已选择");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
