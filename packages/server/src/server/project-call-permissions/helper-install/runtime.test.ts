import { expect, test, vi } from "vitest";
import { createHelperInstallService } from "./runtime.js";

const pty = vi.hoisted(() => ({
  spawn: vi.fn(),
  write: vi.fn(),
  kill: vi.fn(),
  data: (_data: string) => {},
  exit: (_event: { exitCode: number }) => {},
}));
vi.mock("node-pty", () => ({ spawn: pty.spawn }));
vi.mock("../debian-external-proxy-platform.js", () => ({
  detectDebianExternalProxyCapability: () => ({ available: true }),
}));
vi.mock("./paths.js", () => ({
  inspectLinuxHelper: async () => ({ ready: false, path: null, reason: "" }),
}));
vi.mock("./installer.js", () => ({
  prepareLinuxHelperInstall: async () => ({
    command: "/usr/bin/sudo",
    args: ["-k", "--", "/usr/bin/python3", "-I", "-c", "fixed"],
    directory: "/test",
    cleanup: async () => {},
  }),
}));

test("authorization starts with echo off, drops ambient secrets and rejects input before its first prompt", async () => {
  pty.spawn.mockReturnValue({
    write: pty.write,
    kill: pty.kill,
    resize: vi.fn(),
    onData: (callback: (data: string) => void) => {
      pty.data = callback;
    },
    onExit: (callback: (event: { exitCode: number }) => void) => {
      pty.exit = callback;
    },
  });
  const service = createHelperInstallService();
  const owner = {};
  const state = await service.start(owner);
  await Promise.resolve();
  const id = state.task!.id;
  service.subscribe(owner, id, () => {});
  service.input(owner, id, "early-secret\n");
  expect(pty.write).not.toHaveBeenCalled();
  pty.data("stty warning");
  service.input(owner, id, "still-early\n");
  expect(pty.write).not.toHaveBeenCalled();
  pty.data("PASEO_HELPER_AUTH_");
  pty.data("READYPassword:");
  service.input(owner, id, "secret\n");
  expect(pty.write).toHaveBeenCalledExactlyOnceWith("secret\n");
  expect(pty.spawn.mock.calls[0]?.[0]).toBe("/bin/sh");
  expect(pty.spawn.mock.calls[0]?.[1]).toEqual([
    "-c",
    '/bin/stty -echo || exit 1; printf PASEO_HELPER_AUTH_READY; exec "$@"',
    "paseo-helper-authorization",
    "/usr/bin/sudo",
    "-k",
    "--",
    "/usr/bin/python3",
    "-I",
    "-c",
    "fixed",
  ]);
  expect(pty.spawn.mock.calls[0]?.[2].env).toEqual({
    PATH: "/usr/sbin:/usr/bin:/sbin:/bin",
    TERM: "xterm",
    LANG: "C.UTF-8",
  });
  service.detach(owner);
  expect(pty.kill).toHaveBeenCalledExactlyOnceWith("SIGTERM");
  expect((await service.start(owner)).task?.id).toBe(id);
  pty.exit({ exitCode: 143 });
  await vi.waitFor(async () => expect((await service.status(owner)).task?.exitCode).toBe(143));
});
