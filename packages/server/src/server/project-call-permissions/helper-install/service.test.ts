import { afterEach, describe, expect, test, vi } from "vitest";
import { HelperInstallCleanupError, HelperInstallService } from "./service.js";

const noop = () => {};

function fixture() {
  const cleanup = vi.fn(async () => {});
  const write = vi.fn();
  const kill = vi.fn(async () => {});
  const resize = vi.fn();
  let exit: (code: number) => void = () => {};
  let output: (data: string) => void = () => {};
  let ready = false;
  const service = new HelperInstallService({
    supported: () => true,
    inspect: async () => ({ ready, path: ready ? "/root/helper" : null, reason: "" }),
    prepare: async () => ({
      command: "/usr/bin/sudo",
      args: ["fixed"],
      directory: "/private/task",
      cleanup,
    }),
    spawn: (_command, _args, callbacks) => {
      exit = callbacks.onExit;
      output = callbacks.onData;
      return { write, kill, resize };
    },
    timeoutMs: 1000,
    retentionMs: 500,
  });
  return {
    service,
    cleanup,
    write,
    kill,
    resize,
    exit: (code: number) => exit(code),
    output: (data: string) => output(data),
    ready: () => {
      ready = true;
    },
  };
}

afterEach(() => vi.useRealTimers());

describe("Host helper installation service", () => {
  test("is idempotent for the owner and excludes another connection", async () => {
    const f = fixture();
    const owner = {};
    const other = {};
    const first = await f.service.start(owner);
    const second = await f.service.start(owner);
    expect(second.task?.id).toBe(first.task?.id);
    await expect(f.service.start(other)).rejects.toThrow("其他连接");
    await Promise.resolve();
    const id = (await f.service.status(owner)).task!.id;
    expect((await f.service.status(other)).task).toBeNull();
    expect(() => f.service.subscribe(other, id, noop)).toThrow();
    f.service.cancel(owner, id);
  });

  test("streams authorization live without exposing input in status or another connection", async () => {
    const f = fixture();
    const owner = {};
    await f.service.start(owner);
    await Promise.resolve();
    const id = (await f.service.status(owner)).task!.id;
    const receive = vi.fn();
    f.service.subscribe(owner, id, receive);
    f.service.input(owner, id, "secret\n");
    expect(f.write).toHaveBeenCalledWith("secret\n");
    expect(JSON.stringify(await f.service.status(owner))).not.toContain("secret");
    expect(() => f.service.input({}, id, "other")).toThrow();
    f.output("sudo prompt");
    expect(receive).toHaveBeenCalledWith("sudo prompt");
    f.ready();
    f.exit(0);
    await vi.waitFor(async () =>
      expect((await f.service.status(owner)).task?.phase).toBe("succeeded"),
    );
    expect(f.cleanup).toHaveBeenCalledOnce();
  });

  test("does not claim success when the installed helper is not usable", async () => {
    const f = fixture();
    const owner = {};
    await f.service.start(owner);
    await Promise.resolve();
    const id = (await f.service.status(owner)).task!.id;
    f.service.subscribe(owner, id, () => {});
    f.exit(0);
    await vi.waitFor(async () =>
      expect((await f.service.status(owner)).task?.phase).toBe("failed"),
    );
  });

  test("cancels on owner disconnect and cleans preparation and PTY", async () => {
    const f = fixture();
    const owner = {};
    await f.service.start(owner);
    await Promise.resolve();
    const id = (await f.service.status(owner)).task!.id;
    f.service.subscribe(owner, id, () => {});
    f.service.detach(owner);
    expect(f.kill).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(f.cleanup).toHaveBeenCalledOnce());
    expect((await f.service.status(owner)).task?.phase).toBe("cancelled");
  });

  test("expires authorization and then evicts the terminal task", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const owner = {};
    await f.service.start(owner);
    await Promise.resolve();
    const id = (await f.service.status(owner)).task!.id;
    f.service.subscribe(owner, id, () => {});
    await vi.advanceTimersByTimeAsync(1001);
    expect(f.kill).toHaveBeenCalledOnce();
    expect((await f.service.status(owner)).task?.phase).toBe("failed");
    await vi.advanceTimersByTimeAsync(501);
    expect((await f.service.status(owner)).task).toBeNull();
  });

  test("keeps the Host installation lock until the old PTY exits and cleanup finishes", async () => {
    let exited!: () => void;
    const prepare = vi.fn(async () => ({
      command: "sudo",
      args: [],
      directory: "/task",
      cleanup: async () => {},
    }));
    const service = new HelperInstallService({
      supported: () => true,
      inspect: async () => ({ ready: false, path: null, reason: "" }),
      prepare,
      spawn: () => ({
        write: () => {},
        resize: () => {},
        kill: () =>
          new Promise<void>((resolve) => {
            exited = resolve;
          }),
      }),
    });
    const owner = {};
    const first = await service.start(owner);
    await Promise.resolve();
    service.subscribe(owner, first.task!.id, () => {});
    service.cancel(owner, first.task!.id);
    expect((await service.start(owner)).task?.id).toBe(first.task?.id);
    await expect(service.start({})).rejects.toThrow("其他连接");
    expect(prepare).toHaveBeenCalledOnce();
    exited();
    await vi.waitFor(async () =>
      expect((await service.start(owner)).task?.id).not.toBe(first.task?.id),
    );
    const next = await service.status(owner);
    service.cancel(owner, next.task!.id);
  });

  test("refuses installation when the configured helper path would override its result", async () => {
    const prepare = vi.fn();
    const service = new HelperInstallService({
      supported: () => true,
      inspect: async () => ({
        ready: false,
        path: "/old/helper",
        reason: "missing",
        installationBlockedReason: "请移除 PASEO_LINUX_NETWORK_HELPER_PATH",
      }),
      prepare,
      spawn: vi.fn(),
    });
    const owner = {};
    await service.start(owner);
    expect((await service.status(owner)).task?.error).toContain("PASEO_LINUX_NETWORK_HELPER_PATH");
    expect(prepare).not.toHaveBeenCalled();
  });

  test("retains a static authorization failure reason and exit code without terminal text", async () => {
    const f = fixture();
    const owner = {};
    const first = await f.service.start(owner);
    await Promise.resolve();
    const id = first.task!.id;
    f.service.subscribe(owner, id, () => {});
    f.output("PRIVATE_USERNAME is not in the sudoers file.");
    f.exit(1);
    const state = await f.service.status(owner);
    expect(state.task?.error).toContain("sudo 权限");
    expect(state.task?.exitCode).toBe(1);
    expect(JSON.stringify(state)).not.toContain("PRIVATE_USERNAME");
  });

  test("a late preparation cleanup failure retains the installation lock", async () => {
    let prepared!: (value: {
      directory: string;
      command: string;
      args: string[];
      cleanup(): Promise<void>;
    }) => void;
    const service = new HelperInstallService({
      supported: () => true,
      inspect: async () => ({ ready: false, path: null, reason: "" }),
      prepare: () =>
        new Promise((resolve) => {
          prepared = resolve;
        }),
      spawn: vi.fn(),
    });
    const owner = {};
    const first = await service.start(owner);
    service.cancel(owner, first.task!.id);
    prepared({
      directory: "/test",
      command: "sudo",
      args: [],
      cleanup: async () => {
        throw new Error("EACCES");
      },
    });
    await vi.waitFor(async () =>
      expect((await service.status(owner)).task?.error).toContain("尚未完成清理"),
    );
    expect((await service.start(owner)).task?.id).toBe(first.task?.id);
    await expect(service.start({})).rejects.toThrow("其他连接");
  });

  test("cleanup failure before preparation returns also retains its cleanup ownership and lock", async () => {
    const cleanup = vi.fn(async () => {
      throw new Error("EACCES");
    });
    const service = new HelperInstallService({
      supported: () => true,
      inspect: async () => ({ ready: false, path: null, reason: "" }),
      prepare: async () => {
        throw new HelperInstallCleanupError(cleanup);
      },
      spawn: vi.fn(),
    });
    const owner = {};
    const first = await service.start(owner);
    await vi.waitFor(async () =>
      expect((await service.status(owner)).task?.error).toContain("尚未完成清理"),
    );
    expect(cleanup).toHaveBeenCalledOnce();
    expect((await service.start(owner)).task?.id).toBe(first.task?.id);
    await expect(service.start({})).rejects.toThrow("其他连接");
  });
});
