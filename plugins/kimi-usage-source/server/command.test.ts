import { describe, expect, it } from "vitest";
import { runUsageCommand, usageCommandError } from "./command.js";

describe("CLI usage commands", () => {
  it("uses the host command API and retains stdout and stderr", async () => {
    await expect(
      runUsageCommand(
        process.execPath,
        ["-e", "process.stdout.write('usage'); process.stderr.write('warning');"],
        { timeoutMs: 5000, maxBufferBytes: 1024 },
      ),
    ).resolves.toEqual({ stdout: "usage", stderr: "warning" });
  });

  it("redacts credentials, compacts stderr and bounds public errors", () => {
    const error = Object.assign(new Error("command failed"), {
      stderr: " \nLogin failed: Bearer secret-token abc.def.ghi\n ",
    });
    expect(usageCommandError(error)).toBe("Login failed: Bearer [REDACTED] [REDACTED_JWT]");
    expect(usageCommandError(new Error("x".repeat(500)))).toHaveLength(300);
    expect(usageCommandError("timeout")).toBe("timeout");
  });

  it("redacts the credentials previously reported by the daemon quota fetcher", () => {
    const error = Object.assign(new Error("fallback"), {
      stderr: "failed with Bearer secret-token and eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature",
    });
    expect(usageCommandError(error)).toBe("failed with Bearer [REDACTED] and [REDACTED_JWT]");
  });
});
