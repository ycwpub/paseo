import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { GatewayAutostart } from "./autostart.js";
const fixture = vi.hoisted(() => ({ exec: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile: (...args: unknown[]) => fixture.exec(...args) }));
let root: string;
const originalPlatform = process.platform;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "gateway-autostart-"));
  fixture.exec.mockReset();
  fixture.exec.mockImplementation((_command, _args, callback) =>
    callback(null, { stdout: "", stderr: "" }),
  );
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
it("escapes systemd interpreter expansions and reloads a restored unit before start", async () => {
  Object.defineProperty(process, "platform", { value: "linux" });
  const python = path.join(root, 'custom $name %h "venv"/bin/python');
  await writeFile(path.join(root, "runtime.json"), JSON.stringify({ interpreter: python }));
  const autostart = new GatewayAutostart(root, root);
  await autostart.register();
  const unit = await readFile(autostart.unitFile, "utf8");
  expect(unit).toContain('custom $$name %%h \\"venv\\"/bin/python');
  await writeFile(autostart.unitFile, "old unit");
  fixture.exec.mockClear();
  await autostart.start();
  expect(fixture.exec.mock.calls.map((args) => args.slice(0, 2))).toEqual([
    ["systemctl", ["--user", "daemon-reload"]],
    ["systemctl", ["--user", "start", autostart.label]],
  ]);
});
