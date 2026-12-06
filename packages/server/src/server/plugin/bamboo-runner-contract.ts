import { constants } from "node:fs";
import { access, readFile, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

const REQUIRED_RUNNER_COMMANDS = [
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
] as const;

export interface BambooPublicCliResolutionOptions {
  env?: NodeJS.ProcessEnv;
}

function executableCandidates(name: string, env: NodeJS.ProcessEnv): string[] {
  return (env.PATH ?? "")
    .split(path.delimiter)
    .filter(Boolean)
    .map((directory) => path.join(directory, name));
}

async function nvmExecutableCandidates(name: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const versionsRoot = path.join(env.NVM_DIR ?? path.join(homedir(), ".nvm"), "versions", "node");
  try {
    const versions = await readdir(versionsRoot);
    return versions
      .sort((left, right) => right.localeCompare(left, undefined, { numeric: true }))
      .map((version) => path.join(versionsRoot, version, "bin", name));
  } catch {
    return [];
  }
}

async function existingFile(candidates: readonly string[]): Promise<string | null> {
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      await access(candidate, constants.R_OK);
      if (!(await stat(candidate)).isFile()) continue;
      return realpath(candidate);
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

export async function resolvePublicBambooCliExecutable(
  options: BambooPublicCliResolutionOptions = {},
): Promise<string> {
  const env = options.env ?? process.env;
  const candidates = [
    ...executableCandidates("life-settle-ai-assistant", env),
    ...(await nvmExecutableCandidates("life-settle-ai-assistant", env)),
  ];
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK);
      if (!(await stat(candidate)).isFile()) continue;
      // Preserve the bin symlink so its Node runtime can be added to subprocess PATH.
      return path.resolve(candidate);
    } catch {
      // Try the next public installation.
    }
  }
  throw new Error("Installed public life-settle-ai-assistant CLI not found on PATH or nvm");
}

async function runnerFromCliExecutable(
  options: BambooPublicCliResolutionOptions,
): Promise<string | null> {
  const executable = await realpath(await resolvePublicBambooCliExecutable(options));
  const packageRoot = path.dirname(path.dirname(executable));
  return await existingFile([
    path.join(packageRoot, "skills", "bamboo", "scripts", "bamboo-alert-runner.mjs"),
    path.join(packageRoot, "scripts", "bamboo", "bamboo-alert-runner.mjs"),
  ]);
}

export async function assertBambooRunnerContract(runnerPath: string): Promise<void> {
  const contractPath = path.join(path.dirname(runnerPath), "bamboo-alert-runner-contracts.mjs");
  let contractSource: string;
  try {
    contractSource = await readFile(contractPath, "utf8");
  } catch (error) {
    throw new Error(`Bamboo Runner 缺少机器可读契约：${contractPath}`, { cause: error });
  }
  const missing = REQUIRED_RUNNER_COMMANDS.filter(
    (command) =>
      !new RegExp(`(?:name|["']name["'])\\s*:\\s*["']${command}["']`, "u").test(contractSource),
  );
  if (missing.length > 0) {
    throw new Error(`Bamboo Runner 契约不兼容，缺少命令：${missing.join(", ")}`);
  }
}

export async function resolveCompatibleBambooRunnerPath(
  options: BambooPublicCliResolutionOptions = {},
): Promise<string> {
  const runnerPath = await runnerFromCliExecutable(options);
  if (!runnerPath) {
    throw new Error(
      "Installed public CLI has no compatible Bamboo Runner; install life-settle-ai-assistant",
    );
  }
  await assertBambooRunnerContract(runnerPath);
  return runnerPath;
}
