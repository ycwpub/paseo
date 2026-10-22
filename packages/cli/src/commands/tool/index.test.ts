import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const cliPath = fileURLToPath(new URL("../../index.ts", import.meta.url));
const scriptPath = fileURLToPath(new URL("./pull_master.py", import.meta.url));
let root: string;
let projects: string;
let gitEnv: NodeJS.ProcessEnv;

function git(directory: string, ...args: string[]): string {
  const result = spawnSync("git", ["-C", directory, ...args], {
    encoding: "utf8",
    env: gitEnv,
  });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

function remoteFixture() {
  const remote = join(root, "remote.git");
  const seed = join(root, "seed");
  mkdirSync(seed);
  git(root, "init", "--bare", "--initial-branch=master", remote);
  git(seed, "init", "--initial-branch=master");
  writeFileSync(join(seed, "tracked.txt"), "first\n");
  git(seed, "add", ".");
  git(seed, "commit", "-m", "first");
  git(seed, "remote", "add", "origin", remote);
  git(seed, "push", "-u", "origin", "master");
  return { remote, seed };
}

function runScript(directory: string, ...args: string[]) {
  return spawnSync("python3", [scriptPath, directory, ...args], {
    encoding: "utf8",
    env: gitEnv,
    timeout: 20000,
  });
}

function runCli(...args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", cliPath, ...args], {
    encoding: "utf8",
    env: gitEnv,
    timeout: 20000,
  });
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "paseo-pull-master-")));
  projects = join(root, "projects with spaces");
  mkdirSync(projects);
  const gitConfig = join(root, "gitconfig");
  writeFileSync(gitConfig, "");
  gitEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Paseo Test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Paseo Test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
    GIT_TERMINAL_PROMPT: "0",
  };
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("built-in pull-master", () => {
  it("is discoverable through the CLI and forwards paths and JSON options", () => {
    const help = runCli("tool", "pull-master", "--help");
    expect(help.status, help.stderr).toBe(0);
    expect(help.stdout).toContain("--remote");
    const result = runCli("tool", "pull-master", projects, "--json");
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      directory: projects,
      remote: "origin",
      total: 0,
      succeeded: 0,
      failed: 0,
      repositories: [],
    });
  }, 30000);

  it("recursively finds repositories, checks out master and fast-forwards from a chosen remote", () => {
    const { remote, seed } = remoteFixture();
    const parent = join(projects, "nested");
    mkdirSync(parent);
    const repo = join(parent, "repo with spaces");
    git(projects, "clone", remote, repo);
    git(repo, "remote", "rename", "origin", "upstream");
    git(repo, "checkout", "-b", "feature");
    writeFileSync(join(seed, "tracked.txt"), "updated\n");
    git(seed, "commit", "-am", "second");
    git(seed, "push");

    const result = runScript(projects, "--remote", "upstream", "--json");
    expect(result.status, result.stderr).toBe(0);
    expect(git(repo, "branch", "--show-current")).toBe("master");
    expect(git(repo, "rev-parse", "HEAD")).toBe(git(seed, "rev-parse", "HEAD"));
    expect(JSON.parse(result.stdout)).toMatchObject({
      remote: "upstream",
      total: 1,
      succeeded: 1,
      failed: 0,
      repositories: [{ path: repo, success: true }],
    });
  });

  it("creates local master when only the remote master exists", () => {
    const { remote } = remoteFixture();
    const repo = join(projects, "repo");
    git(projects, "clone", remote, repo);
    git(repo, "checkout", "-b", "feature");
    git(repo, "branch", "-D", "master");
    const result = runScript(projects, "--json");
    expect(result.status, result.stderr).toBe(0);
    expect(git(repo, "branch", "--show-current")).toBe("master");
  });

  it("creates and tracks master in a single-branch clone of main", () => {
    const { remote, seed } = remoteFixture();
    git(seed, "checkout", "-b", "main");
    git(seed, "push", "-u", "origin", "main");
    const repo = join(projects, "single branch");
    git(projects, "clone", "--single-branch", "--branch", "main", remote, repo);
    const result = runScript(projects, "--json");
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(git(repo, "branch", "--show-current")).toBe("master");
    expect(git(repo, "rev-parse", "--abbrev-ref", "master@{upstream}")).toBe("origin/master");
    expect(git(repo, "rev-parse", "HEAD")).toBe(git(seed, "rev-parse", "master"));
  });

  it("recognizes Git worktrees with a .git file", () => {
    const { remote } = remoteFixture();
    const repo = join(root, "repo");
    git(root, "clone", remote, repo);
    git(repo, "checkout", "-b", "feature");
    const worktree = join(projects, "worktree");
    git(repo, "worktree", "add", worktree, "master");
    const result = runScript(projects, "--json");
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      total: 1,
      repositories: [{ path: worktree, success: true }],
    });
  });

  it("continues after a repository fails and preserves a nonzero CLI exit", () => {
    const { remote } = remoteFixture();
    const failedRepo = join(projects, "failed");
    mkdirSync(failedRepo);
    git(failedRepo, "init", "--initial-branch=master");
    git(projects, "clone", remote, join(projects, "healthy"));
    const result = runCli("--format", "json", "tool", "pull-master", projects);
    expect(result.status, result.stderr).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      total: 2,
      succeeded: 1,
      failed: 1,
      repositories: expect.arrayContaining([
        expect.objectContaining({ path: failedRepo, success: false }),
        expect.objectContaining({ path: join(projects, "healthy"), success: true }),
      ]),
    });
  }, 30000);

  it("rejects non-fast-forward pulls without rewriting commits", () => {
    const { remote, seed } = remoteFixture();
    const repo = join(projects, "repo");
    git(projects, "clone", remote, repo);
    writeFileSync(join(repo, "local.txt"), "local\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "local");
    const originalHead = git(repo, "rev-parse", "HEAD");
    writeFileSync(join(seed, "remote.txt"), "remote\n");
    git(seed, "add", ".");
    git(seed, "commit", "-m", "remote");
    git(seed, "push");
    const result = runScript(projects, "--json");
    expect(result.status, result.stderr).toBe(1);
    expect(git(repo, "rev-parse", "HEAD")).toBe(originalHead);
    expect(JSON.parse(result.stdout)).toMatchObject({ failed: 1, succeeded: 0 });
  });

  it("reports invalid directories as input errors with exit code 2", () => {
    const result = runCli("tool", "pull-master", join(root, "missing"), "--json");
    expect(result.status, result.stderr).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      total: 0,
      error: expect.stringContaining("目录不存在"),
    });
  }, 30000);

  it("retains readable text output by default", () => {
    const result = runScript(projects);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("未找到 Git 仓库");
  });
});
