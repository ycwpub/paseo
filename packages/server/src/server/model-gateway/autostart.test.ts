import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { GatewayAutostart } from "./autostart.js";
import { GatewayInstallError } from "./errors.js";
const fixture = vi.hoisted(() => ({ exec: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile: (...args: unknown[]) => fixture.exec(...args) }));
let root: string;
const originalPlatform = process.platform;
function callbackOf(args: unknown[]) {
  const last = args.at(-1);
  return typeof last === "function" ? (last as (...values: unknown[]) => void) : undefined;
}
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "gateway-autostart-"));
  fixture.exec.mockReset();
  fixture.exec.mockImplementation((...args: unknown[]) => {
    callbackOf(args)?.(null, { stdout: "", stderr: "" });
  });
});
afterEach(async () => {
  Object.defineProperty(process, "platform", { value: originalPlatform });
  await rm(root, { recursive: true, force: true });
});
it("registers the selected interpreter in the macOS LaunchAgent with escaped paths", async () => {
  Object.defineProperty(process, "platform", { value: "darwin" });
  const python = path.join(root, "custom & venv/bin/python");
  await writeFile(path.join(root, "runtime.json"), JSON.stringify({ interpreter: python }));
  const autostart = new GatewayAutostart(root, root);
  await autostart.register();
  const plist = await readFile(autostart.unitFile, "utf8");
  expect(plist).toContain("custom &amp; venv/bin/python");
  expect(plist).not.toContain("<string>" + path.join(root, "venv/bin/python"));
});
it("writes an unquoted systemd WorkingDirectory and verifies the unit before enabling it", async () => {
  Object.defineProperty(process, "platform", { value: "linux" });
  const directory = path.join(root, 'gateway $dir %h "quoted"');
  await mkdir(directory, { recursive: true });
  const python = path.join(directory, 'custom $name %h "venv"/bin/python');
  await writeFile(path.join(directory, "runtime.json"), JSON.stringify({ interpreter: python }));
  const autostart = new GatewayAutostart(directory, root);
  await autostart.register();
  const unit = await readFile(autostart.unitFile, "utf8");
  expect(unit).toContain(`\nWorkingDirectory=${directory.replaceAll("%", "%%")}\n`);
  expect(unit).not.toContain('WorkingDirectory="');
  expect(unit).toContain('custom $$name %%h \\"venv\\"/bin/python');
  expect(fixture.exec.mock.calls.map((args) => args.slice(0, 2))).toEqual([
    ["systemd-analyze", ["--user", "verify", autostart.unitFile]],
    ["systemctl", ["--user", "daemon-reload"]],
    ["systemctl", ["--user", "enable", autostart.label]],
  ]);
  await writeFile(autostart.unitFile, "old unit");
  fixture.exec.mockClear();
  await autostart.start();
  expect(fixture.exec.mock.calls.map((args) => args.slice(0, 2))).toEqual([
    ["systemctl", ["--user", "daemon-reload"]],
    ["systemctl", ["--user", "start", autostart.label]],
  ]);
});
it("previews an unquoted WorkingDirectory and validates it with systemd-analyze", async () => {
  Object.defineProperty(process, "platform", { value: "linux" });
  await writeFile(
    path.join(root, "runtime.json"),
    JSON.stringify({ interpreter: "/usr/bin/python3" }),
  );
  const autostart = new GatewayAutostart(root, root);
  const unit = await autostart.previewUnit();
  expect(unit).toContain(`\nWorkingDirectory=${root.replaceAll("%", "%%")}\n`);
  expect(unit).not.toContain('WorkingDirectory="');
  expect(await autostart.verifyPreviewUnit()).toEqual({
    ok: true,
    message: "systemd unit 校验通过",
  });
  expect(fixture.exec.mock.calls.map((args) => args.slice(0, 2))).toEqual([
    ["systemd-analyze", ["--user", "verify", expect.stringMatching(/\.service$/)]],
  ]);
});
it("stops registration with sanitized unit diagnostics when systemd-analyze rejects the unit", async () => {
  Object.defineProperty(process, "platform", { value: "linux" });
  await writeFile(
    path.join(root, "runtime.json"),
    JSON.stringify({ interpreter: "/usr/bin/python3" }),
  );
  const autostart = new GatewayAutostart(root, root);
  fixture.exec.mockImplementation((...args: unknown[]) => {
    const [command] = args;
    if (command === "systemd-analyze") {
      callbackOf(args)?.(
        Object.assign(new Error("Command failed"), {
          code: 1,
          stderr: "WorkingDirectory= path is not absolute\nAuthorization: Bearer secret-token",
        }),
      );
      return;
    }
    callbackOf(args)?.(null, { stdout: "", stderr: "" });
  });
  const error = await autostart.register().catch((value: unknown) => value);
  expect(error).toBeInstanceOf(GatewayInstallError);
  expect(error).toMatchObject({
    stage: "unit",
    exitCode: 1,
    message: "生成的 systemd unit 校验失败，请检查自启路径配置",
  });
  expect((error as GatewayInstallError).stderr).toContain("WorkingDirectory= path is not absolute");
  expect((error as GatewayInstallError).stderr).not.toContain("secret-token");
  expect(
    fixture.exec.mock.calls.some(
      ([command, args]) =>
        command === "systemctl" && Array.isArray(args) && args.includes("enable"),
    ),
  ).toBe(false);
});
