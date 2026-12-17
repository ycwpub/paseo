import { describe, expect, it, vi } from "vitest";
import type { CliLoginProfile } from "@getpaseo/protocol/tools/cli-login-profiles";
import type { CliLoginCommandResult, CliLoginProfileGateway } from "./cli-login-profiles-model";
import { openCliLoginProfileRunModel } from "./cli-login-profile-run-model";

const profile: CliLoginProfile = {
  id: "manual",
  name: "Manual CLI",
  command: "my-cli",
  statusArgs: ["auth", "status"],
  loginArgs: ["auth", "login"],
  refreshArgs: ["auth", "refresh"],
  credentialArgs: ["auth", "info"],
};
const ok: CliLoginCommandResult = { exitCode: 0, stdout: "", stderr: "", error: null };
function setup(overrides: Partial<CliLoginProfile> = {}, enabled = true) {
  const run = vi.fn<CliLoginProfileGateway["runCliLoginProfile"]>(async (id, operation) => ({
    id,
    operation,
    result: { ...ok, stdout: operation === "credential" ? "账号：user，有效期：明天" : "" },
    error: null,
  }));
  const gateway = { runCliLoginProfile: run } as unknown as CliLoginProfileGateway;
  const runtime = { profile: { ...profile, ...overrides }, gateway, enabled };
  return { model: openCliLoginProfileRunModel(runtime), run, runtime };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
describe("CLI login automatic checks", () => {
  it("retains custom authentication truth on parser failure and rechecks after a script edit", async () => {
    const customAdapter = { name: "公司 CLI", code: "original parser" };
    const { model, run, runtime } = setup({ customAdapter, credentialArgs: [] });
    run.mockResolvedValueOnce({
      id: profile.id,
      operation: "status",
      error: null,
      result: { ...ok, loginState: "authenticated", stdout: "已登录" },
    });
    await model.start();
    run.mockImplementation(async (id, operation) => ({
      id,
      operation,
      error: null,
      result: { ...ok, error: "自定义适配器输出不是合法 JSON" },
    }));
    expect(await model.run("refresh")).toBe(false);
    expect(model.getState()).toMatchObject({
      statusKey: "statusOk",
      error: "自定义适配器输出不是合法 JSON",
    });
    run.mockImplementation(async (id, operation) => ({
      id,
      operation,
      error: null,
      result: { ...ok, loginState: "unauthenticated", stdout: "未登录" },
    }));
    model.applyRuntime({
      ...runtime,
      profile: { ...runtime.profile, customAdapter: { ...customAdapter, code: "new parser" } },
    });
    await vi.waitFor(() =>
      expect(model.getState()).toMatchObject({
        busy: null,
        statusKey: "statusLoggedOut",
        error: null,
      }),
    );
    expect(run).toHaveBeenCalledTimes(4);
  });
  it("checks status and credentials once at startup without running login or refresh", async () => {
    const { model, run } = setup();
    await model.start();
    await model.start();
    expect(run.mock.calls.map((call) => call[1])).toEqual(["status", "credential"]);
    expect(model.getState()).toMatchObject({ statusKey: "statusOk", busy: null, canLogin: true });
    expect(model.getState().credentialResult?.stdout).toContain("账号：user");
  });
  it.each(["login", "refresh"] as const)(
    "checks again after %s and keeps operation output",
    async (operation) => {
      const { model, run } = setup();
      await model.start();
      await model.run(operation);
      expect(run.mock.calls.map((call) => call[1])).toEqual([
        "status",
        "credential",
        operation,
        "status",
        "credential",
      ]);
      expect(model.getState()).toMatchObject({ statusKey: "statusOk", busy: null });
      expect(model.getState().operationResult?.operation).toBe(operation);
      expect(model.getState().credentialResult?.operation).toBe("credential");
    },
  );
  it("does not let credential results overwrite detected login state", async () => {
    const { model, run } = setup();
    run.mockImplementation(async (id, operation) => ({
      id,
      operation,
      error: null,
      result:
        operation === "credential" ? { ...ok, loginState: "unknown", stdout: "凭证摘要" } : ok,
    }));
    await model.start();
    expect(model.getState().statusKey).toBe("statusOk");
    expect(model.getState().credentialResult?.stdout).toBe("凭证摘要");
  });
  it("preserves detected state and reports a later status query error", async () => {
    const { model, run } = setup();
    await model.start();
    run.mockImplementation(async (id, operation) => ({
      id,
      operation,
      error: null,
      result: operation === "status" ? { ...ok, exitCode: null, error: "状态查询失败" } : ok,
    }));
    await model.run("refresh");
    expect(model.getState()).toMatchObject({
      statusKey: "statusOk",
      error: "状态查询失败",
      busy: null,
    });
  });
  it("skips unconfigured credentials and blocks an unconfigured refresh", async () => {
    const { model, run } = setup({ credentialArgs: [], refreshArgs: [] });
    await model.start();
    expect(model.getState()).toMatchObject({
      statusKey: "statusOk",
      canRefresh: false,
      credentialResult: null,
    });
    expect(await model.run("refresh")).toBe(false);
    expect(run.mock.calls.map((call) => call[1])).toEqual(["status"]);
  });
  it("waits for an enabled host and checks again when commands change", async () => {
    const { model, run, runtime } = setup({}, false);
    await model.start();
    expect(run).not.toHaveBeenCalled();
    model.applyRuntime({ ...runtime, enabled: true });
    await vi.waitFor(() => expect(model.getState().busy).toBe(null));
    expect(run).toHaveBeenCalledTimes(2);
    model.applyRuntime({ ...runtime, enabled: true, profile: { ...profile, command: "new-cli" } });
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(4));
    model.applyRuntime({ ...runtime, enabled: true, profile: { ...profile, command: "new-cli" } });
    expect(run).toHaveBeenCalledTimes(4);
  });
  it("prevents overlapping clicks while automatic checks are running", async () => {
    const { model, run } = setup();
    const pending = deferred<Awaited<ReturnType<typeof run>>>();
    run.mockImplementationOnce(() => pending.promise);
    const started = model.start();
    expect(await model.run("login")).toBe(false);
    expect(model.getState().canLogin).toBe(false);
    pending.resolve({ id: profile.id, operation: "status", result: ok, error: null });
    await started;
    expect(run.mock.calls.map((call) => call[1])).toEqual(["status", "credential"]);
  });
  it.each(["disconnect", "close", "replace"] as const)(
    "discards late results after %s",
    async (change) => {
      const { model, run, runtime } = setup();
      const pending = deferred<Awaited<ReturnType<typeof run>>>();
      run.mockImplementationOnce(() => pending.promise);
      const started = model.start();
      if (change === "close") model.close();
      else if (change === "disconnect") model.applyRuntime({ ...runtime, enabled: false });
      else model.applyRuntime({ ...runtime, profile: { ...profile, command: "new-cli" } });
      await Promise.resolve();
      pending.resolve({
        id: profile.id,
        operation: "status",
        result: { ...ok, loginState: "unauthenticated" },
        error: null,
      });
      await started;
      if (change === "replace") {
        await vi.waitFor(() => expect(model.getState().busy).toBe(null));
        expect(model.getState().statusKey).toBe("statusOk");
      } else {
        expect(run).toHaveBeenCalledTimes(1);
        expect(model.getState().credentialResult).toBeNull();
      }
      expect(model.getState().statusKey).not.toBe("statusLoggedOut");
    },
  );
  it("shows credential failures without replacing the checked state", async () => {
    const { model, run } = setup();
    run.mockImplementation(async (id, operation) => ({
      id,
      operation,
      error: operation === "credential" ? "凭证查询失败" : null,
      result: ok,
    }));
    await model.start();
    expect(model.getState()).toMatchObject({
      statusKey: "statusOk",
      error: "凭证查询失败",
      busy: null,
    });
  });
  it("retains known status when a list refresh fails to recheck it", async () => {
    const { model, run, runtime } = setup();
    await model.start();
    run.mockImplementation(async (id, operation) => ({
      id,
      operation,
      error: operation === "status" ? "查询失败" : null,
      result: ok,
    }));
    model.applyRuntime({ ...runtime, refreshKey: 1 });
    await vi.waitFor(() => expect(model.getState().busy).toBe(null));
    expect(model.getState()).toMatchObject({ statusKey: "statusOk", error: "查询失败" });
  });
  it("reports failed login commands and still checks actual status afterwards", async () => {
    const { model, run } = setup();
    await model.start();
    run.mockImplementation(async (id, operation) => ({
      id,
      operation,
      error: null,
      result: { ...ok, exitCode: operation === "login" ? 2 : 0 },
    }));
    expect(await model.run("login")).toBe(false);
    expect(model.getState()).toMatchObject({
      statusKey: "statusOk",
      error: "CLI 命令执行失败（退出码 2）。",
      busy: null,
    });
    expect(run.mock.calls.map((call) => call[1])).toEqual([
      "status",
      "credential",
      "login",
      "status",
      "credential",
    ]);
  });
  it("starts a fresh lifecycle after effect cleanup and ignores the retired request", async () => {
    const { model, run } = setup();
    const pending = deferred<Awaited<ReturnType<typeof run>>>();
    run.mockImplementationOnce(() => pending.promise);
    const retired = model.start();
    model.close();
    await model.start();
    pending.resolve({
      id: profile.id,
      operation: "status",
      result: { ...ok, loginState: "unauthenticated" },
      error: null,
    });
    await retired;
    expect(model.getState()).toMatchObject({ statusKey: "statusOk", busy: null });
    expect(run.mock.calls.map((call) => call[1])).toEqual(["status", "status", "credential"]);
  });
});
