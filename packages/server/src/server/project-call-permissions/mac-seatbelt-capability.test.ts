import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { inspectMacSeatbeltCapability } from "./mac-seatbelt-capability.js";

describe("macOS Seatbelt capability", () => {
  it("is unavailable on other hosts without probing", async () => {
    expect(await inspectMacSeatbeltCapability({ platform: "linux" })).toEqual({
      available: false,
      reason: "Seatbelt 网络隔离仅支持 macOS",
    });
  });

  it.skipIf(process.platform !== "darwin")(
    "verifies real allowed and denied connections",
    async () => {
      expect(await inspectMacSeatbeltCapability()).toEqual({ available: true, reason: "" });
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "preserves Node mode when the daemon runtime is Electron",
    async () => {
      const directory = await mkdtemp(path.join(tmpdir(), "paseo-seatbelt-runtime-"));
      const executable = path.join(directory, "sandbox-exec");
      try {
        await writeFile(
          executable,
          '#!/bin/sh\n[ "$ELECTRON_RUN_AS_NODE" = 1 ] || exit 90\nexec /usr/bin/sandbox-exec "$@"\n',
          { mode: 0o700 },
        );
        expect(await inspectMacSeatbeltCapability({ executable })).toEqual({
          available: true,
          reason: "",
        });
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "fails closed if sandbox-exec cannot launch",
    async () => {
      expect(
        await inspectMacSeatbeltCapability({ executable: "/nonexistent/paseo-sandbox-exec" }),
      ).toMatchObject({ available: false });
    },
  );
});
