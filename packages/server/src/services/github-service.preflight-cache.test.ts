import { afterEach, describe, expect, test, vi } from "vitest";
import * as executables from "../executable-resolution/executable-resolution.js";
import { createCachedCliPathResolver } from "./forge-cli-command.js";
import {
  createGitHubService,
  GitHubCliMissingError,
  type GitHubCommandRunner,
} from "./github-service.js";

afterEach(() => {
  vi.restoreAllMocks();
});

function createService(resolveGhPath: () => Promise<string | null>) {
  const runner = vi.fn<GitHubCommandRunner>(async () => ({ stdout: "[]", stderr: "" }));
  const resolveRepoHost = vi.fn(async () => "github.example.com");
  const service = createGitHubService({ runner, resolveGhPath, resolveRepoHost });
  return { service, runner, resolveRepoHost };
}

describe("GitHub service preflight cache", () => {
  test("reuses a successful probe across distinct commands without caching their results", async () => {
    const resolveGhPath = vi.fn(async () => "/test/bin/gh");
    const { service, runner } = createService(resolveGhPath);
    try {
      await service.listIssues({ cwd: "/repo", query: "first" });
      await service.listPullRequests({ cwd: "/repo", query: "second" });
      expect(resolveGhPath).toHaveBeenCalledTimes(1);
      expect(runner).toHaveBeenCalledTimes(2);
      expect(runner.mock.calls.map((call) => call[0])).toEqual([
        expect.arrayContaining(["issue", "list", "first"]),
        expect.arrayContaining(["pr", "list", "second"]),
      ]);
      expect(runner).toHaveBeenLastCalledWith(expect.any(Array), {
        cwd: "/repo",
        envOverlay: { GH_HOST: "github.example.com" },
      });
    } finally {
      service.dispose?.();
    }
  });

  test("collapses concurrent preflights for different workspaces into one pending probe", async () => {
    let resolve!: (path: string) => void;
    const pending = new Promise<string>((done) => {
      resolve = done;
    });
    const resolveGhPath = vi.fn(() => pending);
    const { service, runner } = createService(resolveGhPath);
    try {
      const first = service.listIssues({ cwd: "/first" });
      const second = service.listPullRequests({ cwd: "/second" });
      expect(resolveGhPath).toHaveBeenCalledTimes(1);
      expect(runner).not.toHaveBeenCalled();
      resolve("/test/bin/gh");
      await Promise.all([first, second]);
      expect(runner).toHaveBeenCalledTimes(2);
    } finally {
      resolve("/test/bin/gh");
      service.dispose?.();
    }
  });

  test("evicts a miss so an installation can be discovered and then cached", async () => {
    const resolveGhPath = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValue("/new/bin/gh");
    const { service, runner } = createService(resolveGhPath);
    try {
      await expect(service.listIssues({ cwd: "/repo" })).rejects.toBeInstanceOf(
        GitHubCliMissingError,
      );
      expect(runner).not.toHaveBeenCalled();
      await service.listIssues({ cwd: "/repo" });
      await service.listPullRequests({ cwd: "/repo" });
      expect(resolveGhPath).toHaveBeenCalledTimes(2);
      expect(runner).toHaveBeenCalledTimes(2);
    } finally {
      service.dispose?.();
    }
  });

  test("evicts a rejected probe and caches the subsequent successful resolution", async () => {
    const error = new Error("PATH probe unavailable");
    const resolveGhPath = vi
      .fn<() => Promise<string | null>>()
      .mockRejectedValueOnce(error)
      .mockResolvedValue("/recovered/bin/gh");
    const { service, runner } = createService(resolveGhPath);
    try {
      await expect(service.listIssues({ cwd: "/repo" })).rejects.toBe(error);
      expect(runner).not.toHaveBeenCalled();
      await service.listIssues({ cwd: "/repo" });
      await service.listPullRequests({ cwd: "/repo" });
      expect(resolveGhPath).toHaveBeenCalledTimes(2);
    } finally {
      service.dispose?.();
    }
  });

  test("checkout invalidation refreshes host identity but retains the process-wide binary fact", async () => {
    const resolveGhPath = vi.fn(async () => "/test/bin/gh");
    const { service, runner, resolveRepoHost } = createService(resolveGhPath);
    try {
      await service.listIssues({ cwd: "/repo" });
      resolveRepoHost.mockResolvedValue("other.example.com");
      service.invalidate({ cwd: "/repo" });
      await service.listIssues({ cwd: "/repo" });
      expect(resolveGhPath).toHaveBeenCalledTimes(1);
      expect(resolveRepoHost).toHaveBeenCalledTimes(2);
      expect(runner).toHaveBeenLastCalledWith(expect.any(Array), {
        cwd: "/repo",
        envOverlay: { GH_HOST: "other.example.com" },
      });
    } finally {
      service.dispose?.();
    }
  });

  test("keeps injected runners independent from a host gh installation", async () => {
    const probe = vi.spyOn(executables, "findExecutable").mockResolvedValue(null);
    const runner = vi.fn(async () => ({ stdout: "[]", stderr: "" }));
    const service = createGitHubService({ runner, resolveRepoHost: async () => null });
    try {
      await expect(service.listIssues({ cwd: "/repo" })).resolves.toEqual([]);
      expect(probe).not.toHaveBeenCalled();
      expect(runner).toHaveBeenCalledTimes(1);
    } finally {
      service.dispose?.();
    }
  });

  test("does not share preflight cache state across service instances", async () => {
    const resolveGhPath = vi.fn(async () => "/test/bin/gh");
    const first = createService(resolveGhPath).service;
    const second = createService(resolveGhPath).service;
    try {
      await first.listIssues({ cwd: "/repo" });
      await second.listIssues({ cwd: "/repo" });
      expect(resolveGhPath).toHaveBeenCalledTimes(2);
    } finally {
      first.dispose?.();
      second.dispose?.();
    }
  });
});

describe("Existing cached resolver invalidation", () => {
  test("ignores a different path and re-resolves after invalidating the current path", async () => {
    const probe = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce("/first/bin/gh")
      .mockResolvedValue("/second/bin/gh");
    const resolve = createCachedCliPathResolver(probe);
    expect(await resolve()).toBe("/first/bin/gh");
    resolve.invalidate("/unrelated/bin/gh");
    expect(await resolve()).toBe("/first/bin/gh");
    resolve.invalidate("/first/bin/gh");
    expect(await resolve()).toBe("/second/bin/gh");
    expect(probe).toHaveBeenCalledTimes(2);
  });

  test("a stale in-flight result cannot repopulate a cache after explicit invalidation", async () => {
    let complete!: (path: string) => void;
    const stale = new Promise<string>((resolve) => {
      complete = resolve;
    });
    const probe = vi
      .fn<() => Promise<string | null>>()
      .mockReturnValueOnce(stale)
      .mockResolvedValue("/current/bin/gh");
    const resolve = createCachedCliPathResolver(probe);
    const first = resolve();
    resolve.invalidate();
    expect(await resolve()).toBe("/current/bin/gh");
    complete("/stale/bin/gh");
    expect(await first).toBe("/stale/bin/gh");
    expect(await resolve()).toBe("/current/bin/gh");
    expect(probe).toHaveBeenCalledTimes(2);
  });
});
