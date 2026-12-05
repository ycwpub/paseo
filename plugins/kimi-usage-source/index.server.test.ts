import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UsageSourceRegistration } from "@getpaseo/plugin/server/usage";
import contribute from "./index.server.js";
import { runUsageCommand } from "./server/command.js";

vi.mock("./server/command.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./server/command.js")>()),
  runUsageCommand: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("extended CLI usage registrations", () => {
  it("keeps Kimi and registers both Aiden backends and TRAE CLI", async () => {
    const sources: UsageSourceRegistration[] = [];
    contribute({ registerUsageSource: (source) => sources.push(source) });
    expect(sources.map((source) => source.id)).toEqual([
      "kimi",
      "aiden-codex",
      "aiden-claude",
      "traecli",
    ]);
    for (const source of sources.slice(1)) {
      const global = await source.discover({ kind: "global" });
      expect(global).toHaveLength(1);
      expect(source.input.safeParse(global[0]!.input).success).toBe(true);
      expect(await source.discover({ kind: "session", provider: "kimi", env: {} })).toEqual([]);
      expect(
        await source.discover({
          kind: "session",
          provider: source.id.replaceAll("-", "_"),
          env: {},
        }),
      ).toHaveLength(1);
    }
  });

  it("routes registered Aiden fetches through the selected CLI and isolates command accounts", async () => {
    const home = await mkdtemp(join(tmpdir(), "paseo-cli-usage-registration-"));
    try {
      vi.stubEnv("PASEO_HOME", home);
      vi.stubEnv("AIDEN_BIN", "/host/aiden");
      const sources: UsageSourceRegistration[] = [];
      contribute({ registerUsageSource: (source) => sources.push(source) });
      const source = sources.find((entry) => entry.id === "aiden-codex")!;
      const global = (await source.discover({ kind: "global" }))[0]!;
      const session = (
        await source.discover({
          kind: "session",
          provider: "aiden_codex",
          env: { AIDEN_BIN: "/session/aiden" },
        })
      )[0]!;
      expect(global.key).not.toBe(session.key);
      vi.mocked(runUsageCommand).mockResolvedValue({
        stdout: JSON.stringify({
          fetched_at: "2026-08-29T03:00:00.000Z",
          models: [{ id: "gpt-5.6", quota: { available_percent: 60 } }],
        }),
        stderr: "",
      });
      await expect(source.fetch(session.input)).resolves.toMatchObject({
        status: "available",
        observedAt: "2026-08-29T03:00:00.000Z",
        windows: [{ id: "quota:gpt-5.6", usedPct: 40 }],
      });
      expect(runUsageCommand).toHaveBeenCalledWith(
        "/session/aiden",
        ["x", "models", "--json", "--codex", "--timeout", "15000"],
        { timeoutMs: 20_000, maxBufferBytes: 2 * 1024 * 1024 },
      );
      await expect(source.fetch({ command: "" })).rejects.toThrow();
      expect(runUsageCommand).toHaveBeenCalledTimes(1);
      vi.mocked(runUsageCommand).mockRejectedValue(new Error("Login required"));
      await expect(source.fetch(session.input)).resolves.toMatchObject({
        status: "available",
        details: [{ id: "aiden-cache-status" }],
      });
      await expect(source.fetch(global.input)).resolves.toMatchObject({
        status: "unavailable",
        problem: { kind: "no_quota" },
      });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
