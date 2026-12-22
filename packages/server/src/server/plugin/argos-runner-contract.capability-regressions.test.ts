import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  argosBundledRunnerCandidates,
  assertArgosRunnerContract,
  resolveCompatibleArgosRunnerPath,
} from "./argos-runner-contract.js";

const directories: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function runnerWithCommands(commands: readonly string[]): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-argos-runner-contract-"));
  directories.push(directory);
  const file = path.join(directory, "argos-alarm-runner.mjs");
  await writeFile(
    file,
    commands.map((command) => `if (subcommand === "${command}") {}`).join("\n"),
    "utf8",
  );
  return file;
}

describe("assertArgosRunnerContract", () => {
  it("accepts the deterministic commands used by the Paseo orchestrator", async () => {
    const runner = await runnerWithCommands([
      "prepare-single-troubleshoot-data",
      "publish-troubleshooting-doc",
      "publish-sop-doc",
      "validate-result-dir",
      "close-ready-work-items",
      "auto-troubleshoot-drain",
      "render-run-report",
    ]);

    await expect(assertArgosRunnerContract(runner)).resolves.toBeUndefined();
  });

  it("rejects an outdated runner before task execution", async () => {
    const runner = await runnerWithCommands(["prepare-single-troubleshoot-data"]);
    await expect(assertArgosRunnerContract(runner)).rejects.toThrow("Argos Runner 契约不兼容");
  });

  it("resolves an explicit Runner path override and validates its contract", async () => {
    const runner = await runnerWithCommands([
      "prepare-single-troubleshoot-data",
      "publish-troubleshooting-doc",
      "publish-sop-doc",
      "validate-result-dir",
      "close-ready-work-items",
      "auto-troubleshoot-drain",
      "render-run-report",
    ]);
    vi.stubEnv("PASEO_ARGOS_ALERT_RUNNER_PATH", runner);

    await expect(resolveCompatibleArgosRunnerPath()).resolves.toBe(await realpath(runner));
  });

  it("includes the packaged dist/server/skills location used by the built daemon", () => {
    const moduleDirectory = path.join(
      "/repo",
      "packages",
      "server",
      "dist",
      "server",
      "server",
      "plugin",
    );
    expect(argosBundledRunnerCandidates(moduleDirectory)).toContain(
      path.join(
        "/repo",
        "packages",
        "server",
        "dist",
        "server",
        "skills",
        "life-settle-ai-assistant",
        "scripts",
        "argos_alarm",
        "argos-alarm-runner.mjs",
      ),
    );
  });
});
