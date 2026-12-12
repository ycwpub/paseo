import { expect, test, vi } from "vitest";
import type { PluginServerContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import type { PaseoApi } from "@getpaseo/client";
import { contributeCompanion } from "./index.js";
import { CompanionService } from "./service.js";
import { fixture } from "./fixtures.js";
import * as boards from "../boards/index.js";

test("contribution recovers and runs watches without a client request", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "Main" });
  await f.service.command({
    type: "watch.create",
    name: "Offline",
    command: "printf startup-evidence",
    cwd: f.directory,
    mode: "once",
    intervalSeconds: 1,
    timeoutSeconds: 1,
    cooldownSeconds: 0,
    confirmed: true,
  });
  const server = {
    paseo: f.paseo,
    dataDirectory: f.directory,
    handle: () => {},
    addHook: () => () => {},
  } as unknown as PluginServerContext;
  const recover = vi.spyOn(CompanionService.prototype, "recover");
  const tick = vi.spyOn(CompanionService.prototype, "tick");
  const register = vi.spyOn(boards, "registerBoardsTaskAdapter");
  const cleanup = contributeCompanion(server, { intervalMs: 10 });
  try {
    expect(register).toHaveBeenCalledTimes(1);
    expect(register.mock.calls[0]?.[0]).toBe(f.paseo);
    await vi.waitFor(() => expect(recover).toHaveBeenCalledTimes(1));
    await vi.waitFor(async () => {
      const restored = new CompanionService({ file: f.file, paseo: f.paseo });
      expect((await restored.snapshot()).watches[0]).toMatchObject({
        state: "fired",
        lastOutput: "startup-evidence",
        fireCount: 1,
      });
    });
  } finally {
    cleanup();
    await Promise.allSettled(tick.mock.results.map((result) => result.value));
    recover.mockRestore();
    tick.mockRestore();
    register.mockRestore();
  }
});

test("boards and timers wait for recovery and cleanup stops ticks", async () => {
  const f = await fixture();
  let finish!: () => void;
  const recover = vi.spyOn(f.service, "recover").mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  const tick = vi.spyOn(f.service, "tick").mockResolvedValue();
  const register = vi.spyOn(boards, "registerBoardsTaskAdapter");
  const server = {
    paseo: f.paseo,
    handle: () => {},
    addHook: () => () => {},
  } as unknown as PluginServerContext;
  const cleanup = contributeCompanion(server, {
    service: f.service,
    directory: f.directory,
    intervalMs: 10,
  });
  try {
    let resolved = false;
    const snapshot = register.mock.calls[0]![1].snapshot().then(() => {
      resolved = true;
      return undefined;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(resolved).toBe(false);
    expect(tick).not.toHaveBeenCalled();
    finish();
    await snapshot;
    await vi.waitFor(() => expect(tick).toHaveBeenCalled());
    cleanup();
    const count = tick.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(tick).toHaveBeenCalledTimes(count);
    expect(f.service.abort.signal.aborted).toBe(true);
  } finally {
    cleanup();
    recover.mockRestore();
    tick.mockRestore();
    register.mockRestore();
  }
});

test("failed recovery rejects boards admission and does not tick", async () => {
  const f = await fixture();
  const recover = vi
    .spyOn(f.service, "recover")
    .mockRejectedValue(new Error("corrupt companion state"));
  const tick = vi.spyOn(f.service, "tick");
  const register = vi.spyOn(boards, "registerBoardsTaskAdapter");
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const server = {
    paseo: f.paseo,
    handle: () => {},
    addHook: () => () => {},
  } as unknown as PluginServerContext;
  const cleanup = contributeCompanion(server, {
    service: f.service,
    directory: f.directory,
    intervalMs: 10,
  });
  try {
    await expect(register.mock.calls[0]![1].snapshot()).rejects.toThrow("corrupt companion state");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(tick).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalled();
  } finally {
    cleanup();
    recover.mockRestore();
    tick.mockRestore();
    register.mockRestore();
    log.mockRestore();
  }
});

test("startup recovery can invoke native open hooks without waiting on itself", async () => {
  const f = await fixture();
  const addHook = vi.fn<PluginServerContext["addHook"]>(() => () => {});
  const server = { paseo: f.paseo, handle: () => {}, addHook } as unknown as PluginServerContext;
  const recover = vi.spyOn(f.service, "recover").mockImplementation(async () => {
    await Promise.resolve();
    const call = addHook.mock.calls.find((args) => args[0] === "agent.open.before");
    const hook = call?.[1] as unknown as (
      payload: { request: PluginSessionOpenRequest },
      context: { paseo: PaseoApi },
    ) => Promise<unknown>;
    await hook(
      {
        request: {
          agentId: "main",
          purpose: "interactive",
          tools: [],
        } as unknown as PluginSessionOpenRequest,
      },
      { paseo: f.paseo },
    );
  });
  const register = vi.spyOn(boards, "registerBoardsTaskAdapter");
  const cleanup = contributeCompanion(server, {
    service: f.service,
    directory: f.directory,
    intervalMs: 60000,
  });
  try {
    await register.mock.calls[0]![1].snapshot();
    expect(recover).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
    recover.mockRestore();
    register.mockRestore();
  }
}, 1000);
