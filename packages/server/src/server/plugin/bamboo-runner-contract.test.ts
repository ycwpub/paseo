import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as contract from "./bamboo-runner-contract.js";

const { assertBambooRunnerContract } = contract;
const COMMANDS = [
  "prepare-single-troubleshoot-data",
  "publish-troubleshooting-doc",
  "publish-sop-doc",
  "validate-model-result-json",
  "validate-result-dir",
  "close-ready-work-items",
  "auto-troubleshoot-drain",
  "final-drain-check",
  "render-run-report",
  "prepare-single-alert",
  "verify-single-alert",
  "resume-auto-orchestration",
  "prepare-auto-troubleshoot",
  "split-work-items",
  "validate-report-draft",
  "validate-sop-draft",
  "merge-published-result",
  "prepare-review",
  "finalize-review",
  "validate-review-binding",
  "record-agent-state",
  "close-prepared-work-items",
];

const temporaryDirectories: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

async function runnerWithContract(commands: string[]): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-bamboo-runner-contract-"));
  temporaryDirectories.push(directory);
  const runnerPath = path.join(directory, "bamboo-alert-runner.mjs");
  await mkdir(directory, { recursive: true });
  await writeFile(runnerPath, "export {};\n", "utf8");
  await writeFile(
    path.join(directory, "bamboo-alert-runner-contracts.mjs"),
    `export const commands = ${JSON.stringify(commands.map((name) => ({ name })))};\n`,
    "utf8",
  );
  return runnerPath;
}

describe("assertBambooRunnerContract", () => {
  it("accepts a Runner that exposes every command used by Paseo", async () => {
    const runnerPath = await runnerWithContract(COMMANDS);

    await expect(assertBambooRunnerContract(runnerPath)).resolves.toBeUndefined();
  });

  it("fails before execution when the installed Runner is too old", async () => {
    const runnerPath = await runnerWithContract(["prepare-single-troubleshoot-data"]);
    await expect(assertBambooRunnerContract(runnerPath)).rejects.toThrow(
      "Bamboo Runner 契约不兼容",
    );
  });

  it.each([
    "prepare-single-alert",
    "verify-single-alert",
    "resume-auto-orchestration",
    "prepare-review",
  ])("rejects a legacy contract missing %s", async (missing) => {
    const runnerPath = await runnerWithContract(COMMANDS.filter((name) => name !== missing));
    await expect(assertBambooRunnerContract(runnerPath)).rejects.toThrow(missing);
  });
});

describe("installed public CLI resolution", () => {
  it("resolves the executable via PATH and the runner beside that installation, ignoring bundled overrides", async () => {
    const runnerPath = await runnerWithContract(COMMANDS);
    const root = path.dirname(runnerPath);
    const bin = path.join(root, "bin");
    const scripts = path.join(root, "scripts");
    await mkdir(bin);
    await mkdir(scripts);
    const executable = path.join(scripts, "life-settle-ai-assistant.mjs");
    await writeFile(executable, "#!/usr/bin/env node\n", "utf8");
    await chmod(executable, 0o755);
    await symlink(executable, path.join(bin, "life-settle-ai-assistant"));
    const installedRunner = path.join(root, "skills/bamboo/scripts/bamboo-alert-runner.mjs");
    await mkdir(path.dirname(installedRunner), { recursive: true });
    await writeFile(installedRunner, "export {};\n");
    await writeFile(
      path.join(path.dirname(installedRunner), "bamboo-alert-runner-contracts.mjs"),
      `export const commands = ${JSON.stringify(COMMANDS.map((name) => ({ name })))};`,
    );
    vi.stubEnv("PATH", bin);
    vi.stubEnv("PASEO_BAMBOO_ALERT_RUNNER_PATH", runnerPath);
    expect(contract).toHaveProperty("resolvePublicBambooCliExecutable");
    await expect(contract.resolveCompatibleBambooRunnerPath()).resolves.toBe(
      await realpath(installedRunner),
    );
  });

  it("finds the public executable through nvm when PATH is missing it", async () => {
    const runner = await runnerWithContract(COMMANDS);
    const nvm = path.join(path.dirname(runner), "nvm");
    const oldBin = path.join(nvm, "versions/node/v22.1.0/bin");
    const newBin = path.join(nvm, "versions/node/v24.1.0/bin");
    await mkdir(oldBin, { recursive: true });
    await mkdir(newBin, { recursive: true });
    for (const bin of [oldBin, newBin]) {
      const executable = path.join(bin, "life-settle-ai-assistant");
      await writeFile(executable, "#!/usr/bin/env node\n");
      await chmod(executable, 0o755);
    }
    await expect(
      contract.resolvePublicBambooCliExecutable({ env: { PATH: "", NVM_DIR: nvm } }),
    ).resolves.toBe(path.join(newBin, "life-settle-ai-assistant"));
  });

  it("fails without an installed CLI even when a bundled override is available", async () => {
    const runner = await runnerWithContract(COMMANDS);
    vi.stubEnv("PATH", "");
    vi.stubEnv("NVM_DIR", path.join(path.dirname(runner), "no-nvm"));
    vi.stubEnv("PASEO_BAMBOO_ALERT_RUNNER_PATH", runner);
    await expect(contract.resolveCompatibleBambooRunnerPath()).rejects.toThrow("not found");
  });

  it("does not accept a nonexecutable CLI or directory on PATH", async () => {
    const runner = await runnerWithContract(COMMANDS);
    const root = path.dirname(runner);
    const executable = path.join(root, "life-settle-ai-assistant");
    await writeFile(executable, "#!/usr/bin/env node\n");
    await chmod(executable, 0o644);
    await expect(
      contract.resolvePublicBambooCliExecutable({
        env: { PATH: root, NVM_DIR: path.join(root, "missing") },
      }),
    ).rejects.toThrow("not found");
    await rm(executable);
    await mkdir(executable);
    await expect(
      contract.resolvePublicBambooCliExecutable({
        env: { PATH: root, NVM_DIR: path.join(root, "missing") },
      }),
    ).rejects.toThrow("not found");
  });
});
