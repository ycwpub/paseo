import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseDesktopProjectPathFromArgv, runDesktopStartupForArgv } from "./ark-desktop-routing";

describe("Ark desktop routing", () => {
  const directories: string[] = [];
  afterEach(() => {
    for (const directory of directories) rmSync(directory, { recursive: true, force: true });
    directories.length = 0;
  });
  const argvForHome = (home: string) => [
    "/Applications/Paseo.app/Contents/Frameworks/Paseo Helper (Plugin).app/Contents/MacOS/Paseo Helper (Plugin)",
    "/Applications/Paseo.app/Contents/Resources/server/server/ark/ark-launcher.js",
    "--paseo-home",
    home,
    "--connection",
    "fixture",
    "--agent",
    "codex",
    "--",
    "--version",
  ];

  it("does not open the home directory from an internal Ark version probe", () => {
    const home = mkdtempSync(path.join(tmpdir(), "paseo-ark-home-"));
    directories.push(home);
    expect(
      parseDesktopProjectPathFromArgv({ argv: argvForHome(home), isDefaultApp: false }),
    ).toBeNull();
    expect(parseDesktopProjectPathFromArgv({ argv: ["/Paseo", home], isDefaultApp: false })).toBe(
      home,
    );
  });

  it.each([false, true])(
    "rejects internal startup even with pending GUI request: %s",
    async (hasPendingGuiLaunchRequest) => {
      const runCliPassthroughIfRequested = vi.fn(async () => true);
      const inheritLoginShellEnv = vi.fn();
      const bootstrapGui = vi.fn(async () => {});
      await expect(
        runDesktopStartupForArgv(argvForHome("/home"), {
          hasPendingGuiLaunchRequest,
          runCliPassthroughIfRequested,
          inheritLoginShellEnv,
          bootstrapGui,
        }),
      ).rejects.toThrow("ELECTRON_RUN_AS_NODE=1");
      expect(runCliPassthroughIfRequested).not.toHaveBeenCalled();
      expect(inheritLoginShellEnv).not.toHaveBeenCalled();
      expect(bootstrapGui).not.toHaveBeenCalled();
    },
  );

  it("preserves ordinary GUI startup", async () => {
    const bootstrapGui = vi.fn(async () => {});
    await runDesktopStartupForArgv(["/Paseo", "/project"], {
      hasPendingGuiLaunchRequest: true,
      runCliPassthroughIfRequested: vi.fn(async () => true),
      inheritLoginShellEnv: vi.fn(),
      bootstrapGui,
    });
    expect(bootstrapGui).toHaveBeenCalledOnce();
  });
});
