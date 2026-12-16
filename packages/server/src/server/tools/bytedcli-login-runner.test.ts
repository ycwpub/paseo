import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBytedcliLoginProfile } from "@getpaseo/protocol/tools/cli-login-profiles";
import { runBytedcliLogin, clearBytedcliLoginPending } from "./bytedcli-login-runner.js";

let home: string;
const profile = createBytedcliLoginProfile();
const secret = "private-completion-token-never-in-rpc";
const url = "https://login.example.com/verify?code=abcd";
const response = (data: unknown, exitCode = 0) => ({
  exitCode,
  stdout: JSON.stringify({ status: "success", data }),
  stderr: secret,
  error: null,
});
const pending = () =>
  response({ login_status: "pending", complete_token: secret, verification_uri_complete: url });
const status = (authenticated: boolean) =>
  response({
    authenticated,
    access_token: secret,
    bytecloud_auth: {
      identity: { username: "tester", email: "tester@example.com" },
      expiresAt: "2026-12-17T00:00:00Z",
      refresh_token: secret,
    },
  });
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "paseo-native-cli-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe("native bytedcli authorization", () => {
  it("treats exit zero with authenticated false as logged out", async () => {
    const result = await runBytedcliLogin(home, profile, "status", {
      execute: vi.fn().mockResolvedValue(status(false)),
    });
    expect(result).toMatchObject({
      loginState: "unauthenticated",
      exitCode: 1,
      stderr: "",
      error: null,
    });
    expect(JSON.stringify(result)).not.toContain(secret);
  });
  it("returns only account and expiry for credentials without a second login", async () => {
    const execute = vi.fn().mockResolvedValue(status(true));
    const result = await runBytedcliLogin(home, profile, "credential", { execute });
    expect(result.loginState).toBe("authenticated");
    expect(result.stdout).toContain("tester@example.com");
    expect(result.stdout).toMatch(/2026.*12.*17/);
    expect(JSON.stringify(result)).not.toContain(secret);
    await runBytedcliLogin(home, profile, "login", { execute });
    expect(execute.mock.calls.every((call) => call[1].at(-1) === "status")).toBe(true);
  });
  it("shows one login validity using the refresh credential expiry", async () => {
    const execute = vi.fn().mockResolvedValue(
      response({
        authenticated: true,
        token_expires_at: "2026-12-16T19:14:35Z",
        bytecloud_auth: {
          identity: { email: "tester@example.com" },
          expiresAt: "2026-12-16T19:14:35Z",
          refreshTokenExpiresAt: "2027-01-16T01:14:35.303623+08:00",
          refresh_token: secret,
        },
      }),
    );
    const result = await runBytedcliLogin(home, profile, "credential", { execute });
    expect(result.stdout).toContain("登录有效期：2027");
    expect(result.stdout).not.toContain("2026-12-16");
    expect(result.stdout.match(/有效期/g)).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain(secret);
  });
  it("does not present an invalid expiry or substitute an invalid refresh expiry for a valid one", async () => {
    const execute = vi.fn().mockResolvedValue(
      response({
        authenticated: true,
        bytecloud_auth: {
          identity: { username: "tester" },
          refreshTokenExpiresAt: "unknown",
          expiresAt: "2026-12-17T00:00:00Z",
        },
      }),
    );
    const result = await runBytedcliLogin(home, profile, "credential", { execute });
    expect(result.stdout).toContain("登录有效期：");
    expect(result.stdout).toContain("2026");
    expect(result.stdout).not.toContain("unknown");
  });
  it("persists begin privately and completes on refresh with the official command", async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce(status(false))
      .mockResolvedValueOnce(pending())
      .mockResolvedValueOnce(response({ status: "success" }))
      .mockResolvedValueOnce(status(true));
    const begin = await runBytedcliLogin(home, profile, "login", { execute });
    expect(begin).toMatchObject({ loginState: "pending", error: null });
    expect(begin.stdout).toContain(url);
    expect(JSON.stringify(begin)).not.toContain(secret);
    const directory = join(home, "cli-login-pending");
    const files = await readdir(directory);
    expect(files).toHaveLength(1);
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
    expect((await stat(join(directory, files[0]))).mode & 0o777).toBe(0o600);
    expect(await readFile(join(directory, files[0]), "utf8")).toContain(secret);
    const completed = await runBytedcliLogin(home, profile, "refresh", { execute });
    expect(completed.loginState).toBe("authenticated");
    expect(execute.mock.calls[2][1]).toEqual([
      "--no-auto-upgrade",
      "--json",
      "auth",
      "login",
      "--complete",
      secret,
    ]);
    expect(await readdir(directory)).toEqual([]);
  });
  it("keeps pending on network failure, polling and status checks, without starting twice", async () => {
    const execute = vi.fn().mockResolvedValueOnce(status(false)).mockResolvedValueOnce(pending());
    await runBytedcliLogin(home, profile, "login", { execute });
    execute.mockResolvedValue({ exitCode: null, stdout: secret, stderr: secret, error: secret });
    expect(await runBytedcliLogin(home, profile, "refresh", { execute })).toMatchObject({
      loginState: "pending",
      error: expect.any(String),
    });
    execute.mockResolvedValue(status(false));
    expect((await runBytedcliLogin(home, profile, "login", { execute })).loginState).toBe(
      "pending",
    );
    expect((await runBytedcliLogin(home, profile, "status", { execute })).loginState).toBe(
      "pending",
    );
    execute.mockResolvedValue(response({ login_status: "pending" }));
    expect((await runBytedcliLogin(home, profile, "refresh", { execute })).loginState).toBe(
      "pending",
    );
    expect(execute.mock.calls.filter((call) => call[1].includes("--begin"))).toHaveLength(1);
  });
  it.each(["expired", "denied", "invalid_ticket", "timeout"])(
    "clears terminal completion state %s",
    async (terminal) => {
      const execute = vi
        .fn()
        .mockResolvedValueOnce(status(false))
        .mockResolvedValueOnce(pending())
        .mockResolvedValueOnce(response({ login_status: terminal }, 1));
      await runBytedcliLogin(home, profile, "login", { execute });
      const result = await runBytedcliLogin(home, profile, "refresh", { execute });
      expect(result.loginState).toBe("unauthenticated");
      expect(JSON.stringify(result)).not.toContain(secret);
      expect(await readdir(join(home, "cli-login-pending"))).toEqual([]);
    },
  );
  it("supports camelCase SDK challenges and refresh without pending", async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce(status(false))
      .mockResolvedValueOnce(
        response({
          loginStatus: "pending",
          completeToken: secret,
          challenge: { preferredUrl: url },
        }),
      );
    expect((await runBytedcliLogin(home, profile, "login", { execute })).stdout).toContain(url);
    await clearBytedcliLoginPending(home, profile.id);
    execute.mockResolvedValue(status(true));
    expect((await runBytedcliLogin(home, profile, "refresh", { execute })).loginState).toBe(
      "authenticated",
    );
    expect(execute.mock.calls.at(-1)?.[1]).toEqual(profile.refreshArgs);
  });
  it.each([
    "not JSON " + secret,
    JSON.stringify({ status: "success", data: {} }),
    JSON.stringify({ status: "error", error: { message: secret } }),
  ])("does not expose malformed or unrecognized output", async (stdout) => {
    const result = await runBytedcliLogin(home, profile, "status", {
      execute: vi.fn().mockResolvedValue({ exitCode: 0, stdout, stderr: secret, error: null }),
    });
    expect(result.loginState).toBe("unknown");
    expect(result.error).toBeTruthy();
    expect(JSON.stringify(result)).not.toContain(secret);
  });
  it("expires stale challenges and never submits them for a different command", async () => {
    let time = 1_000;
    const execute = vi.fn().mockResolvedValueOnce(status(false)).mockResolvedValueOnce(pending());
    await runBytedcliLogin(home, profile, "login", { execute, now: () => time });
    time += 20 * 60_000;
    execute.mockResolvedValue(status(false));
    await runBytedcliLogin(home, profile, "refresh", { execute, now: () => time });
    expect(execute.mock.calls.some((call) => call[1].includes("--complete"))).toBe(false);
    time = 1_000;
    execute.mockResolvedValueOnce(status(false)).mockResolvedValueOnce(pending());
    await runBytedcliLogin(home, profile, "login", { execute, now: () => time });
    await runBytedcliLogin(home, { ...profile, command: "/another/bytedcli" }, "refresh", {
      execute,
      now: () => time,
    });
    expect(execute.mock.calls.some((call) => call[1].includes("--complete"))).toBe(false);
  });
  it("shares the total timeout across status and begin", async () => {
    let time = 0;
    const execute = vi.fn().mockImplementation(async (_command, _args, timeout) => {
      expect(timeout).toBe(50_000);
      time += 50_001;
      return status(false);
    });
    const result = await runBytedcliLogin(home, profile, "login", { execute, now: () => time });
    expect(result.error).toBeTruthy();
    expect(execute).toHaveBeenCalledTimes(1);
  });
  it("serializes concurrent login attempts per profile", async () => {
    const execute = vi
      .fn()
      .mockImplementation(async (_command, args) =>
        args.includes("--begin") ? pending() : status(false),
      );
    const results = await Promise.all([
      runBytedcliLogin(home, profile, "login", { execute }),
      runBytedcliLogin(home, profile, "login", { execute }),
    ]);
    expect(results.every((result) => result.loginState === "pending")).toBe(true);
    expect(execute.mock.calls.filter((call) => call[1].includes("--begin"))).toHaveLength(1);
  });
});
