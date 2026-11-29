import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("does not serialize token-bearing HTTP error internals", async () => {
  const paseoHome = await mkdtemp(join(tmpdir(), "paseo-logger-error-redaction-"));
  try {
    const loggerUrl = new URL("./logger.ts", import.meta.url).href;
    const stdout = execFileSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "--eval",
        `
        import { createRootLogger } from ${JSON.stringify(loggerUrl)};
        const cause = new Error("request failed");
        cause.config = { headers: { Authorization: "Bearer secret-user-token" } };
        const error = new Error("Lark API rate limited Bearer direct-secret-token", { cause });
        error.code = 99991400;
        const logger = createRootLogger(undefined, { paseoHome: ${JSON.stringify(paseoHome)} });
        logger.warn({ err: error }, "safe error");
        logger.flush();
      `,
      ],
      { encoding: "utf8", timeout: 10_000 },
    );

    expect(stdout).toContain("Lark API rate limited");
    expect(stdout).toContain("99991400");
    expect(stdout).not.toContain("secret-user-token");
    expect(stdout).not.toContain("direct-secret-token");
  } finally {
    await rm(paseoHome, { recursive: true, force: true });
  }
});
