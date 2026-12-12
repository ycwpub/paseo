import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ChannelsService } from "./service.js";
describe("channel workbench native bridge", () => {
  it("persists only diagnostics preferences in the supplied daemon directory and uses native configuration authority", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "paseo-channel-workbench-"));
    try {
      const service = new ChannelsService(directory);
      await service.saveDiagnostic({ pattern: "ERR", flags: "i", text: "err1" });
      expect((await new ChannelsService(directory).preferences()).pattern).toBe("ERR");
      const configure = vi.fn(async () => ({ enabled: false, activeBotId: "b", bots: [] }));
      await service.configure({ lark: { configure } }, "b", { sessionScope: "chat" });
      expect(configure).toHaveBeenCalledWith({
        botId: "b",
        agentDock: expect.objectContaining({ sessionScope: "chat" }),
      });
      await expect(service.configure(undefined, "b", {})).rejects.toThrow("native channel bridge");
      expect(await service.diagnose({ pattern: "ERR", flags: "i", text: "err1" })).toMatchObject({
        valid: true,
        spans: [{ start: 0, end: 3, text: "err" }],
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
