import { describe, expect, it, vi } from "vitest";
import { runInNewContext } from "node:vm";
import { inspectLinuxHelper, SYSTEM_HELPER_PATH, type InspectLinuxHelperOptions } from "./paths.js";

const legacyPath = "/opt/Paseo/resources/network-helper/paseo-network-helper";
const explicitPath = "/srv/paseo/helper";

function isHelper(file: string) {
  return [SYSTEM_HELPER_PATH, legacyPath, explicitPath].includes(file);
}

function metadata(kind: "file" | "directory" | "symlink", mode: number, uid = 0, gid = 0) {
  return {
    uid,
    gid,
    mode,
    isFile: () => kind === "file",
    isDirectory: () => kind === "directory",
    isSymbolicLink: () => kind === "symlink",
  };
}

function fixture() {
  const run = vi.fn(async (_file: string, args: string[]) => {
    if (args[0] === "--status-json") {
      return JSON.stringify({
        version: "3",
        capability: "project_proxy",
        privilege_active: true,
        strict_ready: true,
      });
    }
    return JSON.stringify({
      namespace: "net:[456]",
      uid: [1000, 1000, 1000, 1000],
      gid: [1000, 1000, 1000, 1000],
      groups: [],
      noNewPrivileges: 1,
    });
  });
  const lstat = vi.fn(async (file: string) =>
    metadata(isHelper(file) ? "file" : "directory", isHelper(file) ? 0o4755 : 0o755),
  );
  const options: InspectLinuxHelperOptions = {
    platform: "linux",
    readOsRelease: () => "ID=debian\n",
    env: {},
    lstat,
    run,
    readNamespace: async () => "net:[123]",
    uid: 1000,
    gid: 1000,
    nodePath: "/usr/bin/node",
  };
  return { options, run, lstat };
}

describe("inspectLinuxHelper", () => {
  it("discovers the canonical helper and proves namespace isolation and dropped credentials", async () => {
    const { options, run } = fixture();
    expect(SYSTEM_HELPER_PATH).toBe("/usr/local/libexec/paseo/paseo-network-helper");
    await expect(inspectLinuxHelper(options)).resolves.toEqual({
      path: SYSTEM_HELPER_PATH,
      ready: true,
      reason: "",
    });
    expect(run.mock.calls[0]).toEqual([SYSTEM_HELPER_PATH, ["--status-json"]]);
    expect(run.mock.calls[1]?.[1].slice(0, 3)).toEqual(["--", "/usr/bin/node", "-e"]);
  });

  it("prefers explicit environment configuration", async () => {
    const { options, lstat } = fixture();
    options.env = { PASEO_LINUX_NETWORK_HELPER_PATH: ` ${explicitPath} ` };
    await expect(inspectLinuxHelper(options)).resolves.toMatchObject({
      path: explicitPath,
      ready: true,
    });
    expect(lstat).not.toHaveBeenCalledWith(SYSTEM_HELPER_PATH);
  });

  it("never falls back from an explicit missing path", async () => {
    const { options, run, lstat } = fixture();
    options.helperPath = explicitPath;
    lstat.mockRejectedValueOnce(new Error("ENOENT"));
    await expect(inspectLinuxHelper(options)).resolves.toMatchObject({
      path: explicitPath,
      ready: false,
    });
    expect(run).not.toHaveBeenCalled();
    expect(lstat).not.toHaveBeenCalledWith(SYSTEM_HELPER_PATH);
  });

  it("discovers the legacy desktop helper only when the canonical path is missing", async () => {
    const { options, lstat } = fixture();
    lstat.mockRejectedValueOnce(Object.assign(new Error("missing"), { code: "ENOENT" }));
    await expect(inspectLinuxHelper(options)).resolves.toMatchObject({
      path: legacyPath,
      ready: true,
    });
  });

  it("returns a missing state when no candidate exists", async () => {
    const { options, lstat, run } = fixture();
    lstat.mockRejectedValue(Object.assign(new Error("missing"), { code: "ENOENT" }));
    await expect(inspectLinuxHelper(options)).resolves.toMatchObject({ path: null, ready: false });
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    ["symlink", metadata("symlink", 0o4755)],
    ["directory", metadata("directory", 0o4755)],
    ["user-owned", metadata("file", 0o4755, 1000)],
    ["user-group", metadata("file", 0o4755, 0, 1000)],
    ["not setuid", metadata("file", 0o755)],
    ["writable", metadata("file", 0o4775)],
    ["setgid", metadata("file", 0o6755)],
  ])("does not execute a %s helper", async (_name, unsafe) => {
    const { options, lstat, run } = fixture();
    lstat.mockResolvedValueOnce(unsafe);
    await expect(inspectLinuxHelper(options)).resolves.toMatchObject({ ready: false });
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    metadata("directory", 0o775),
    metadata("directory", 0o777),
    metadata("directory", 0o755, 1000),
    metadata("symlink", 0o755),
  ])("rejects unsafe ancestors before executing", async (unsafe) => {
    const { options, lstat, run } = fixture();
    lstat.mockImplementation(async (file) =>
      file === "/usr/local"
        ? unsafe
        : metadata(isHelper(file) ? "file" : "directory", isHelper(file) ? 0o4755 : 0o755),
    );
    await expect(inspectLinuxHelper(options)).resolves.toMatchObject({ ready: false });
    expect(run).not.toHaveBeenCalled();
  });

  it.each(["darwin", "win32"] as const)("does not inspect files on %s", async (platform) => {
    const { options, lstat } = fixture();
    await expect(inspectLinuxHelper({ ...options, platform })).resolves.toMatchObject({
      path: null,
      ready: false,
    });
    expect(lstat).not.toHaveBeenCalled();
  });

  it("supports VE Linux but refuses Debian-like Ubuntu", async () => {
    const { options, lstat } = fixture();
    await expect(
      inspectLinuxHelper({ ...options, readOsRelease: () => "ID=velinux" }),
    ).resolves.toMatchObject({ ready: true });
    lstat.mockClear();
    await expect(
      inspectLinuxHelper({ ...options, readOsRelease: () => "ID=ubuntu\nID_LIKE=debian" }),
    ).resolves.toMatchObject({ ready: false });
    expect(lstat).not.toHaveBeenCalled();
  });

  it.each([
    "not json",
    JSON.stringify({
      version: "3",
      capability: "project_proxy",
      privilege_active: false,
      strict_ready: true,
    }),
    JSON.stringify({
      version: "3",
      capability: "other",
      privilege_active: true,
      strict_ready: true,
    }),
  ])("rejects invalid or unprivileged status %s", async (status) => {
    const { options, run } = fixture();
    run.mockResolvedValueOnce(status);
    await expect(inspectLinuxHelper(options)).resolves.toMatchObject({ ready: false });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      namespace: "net:[123]",
      uid: [1000, 1000, 1000, 1000],
      gid: [1000, 1000, 1000, 1000],
      groups: [],
      noNewPrivileges: 1,
    },
    {
      namespace: "net:[456]",
      uid: [1000, 0, 0, 0],
      gid: [1000, 1000, 1000, 1000],
      groups: [],
      noNewPrivileges: 1,
    },
    {
      namespace: "net:[456]",
      uid: [1000, 1000, 1000, 1000],
      gid: [1000, 0, 0, 0],
      groups: [],
      noNewPrivileges: 1,
    },
  ])("rejects a probe without isolated namespace and fully dropped IDs", async (probe) => {
    const { options, run } = fixture();
    run.mockResolvedValueOnce(await run("", ["--status-json"]));
    run.mockResolvedValueOnce(JSON.stringify(probe));
    await expect(inspectLinuxHelper(options)).resolves.toMatchObject({ ready: false });
  });

  it("reports namespace execution failures without treating status-json as readiness", async () => {
    const { options, run } = fixture();
    run.mockImplementation(async (_file, args) => {
      if (args[0] === "--status-json")
        return '{"version":"3","capability":"project_proxy","privilege_active":true,"strict_ready":true}';
      throw new Error("unshare denied");
    });
    const result = await inspectLinuxHelper(options);
    expect(result.ready).toBe(false);
    expect(result.reason).not.toBe("");
  });

  it("executes the actual probe text and parses all four proc credential IDs", async () => {
    const { options, run } = fixture();
    const status = await run("", ["--status-json"]);
    run.mockImplementation(async (_file, args) => {
      if (args[0] === "--status-json") return status;
      let output = "";
      await runInNewContext(args[3]!, {
        require: () => ({
          readFile: async () =>
            "Uid:\t1000\t1000\t1000\t1000\nGid:\t1000\t1000\t1000\t1000\nGroups:\t\nNoNewPrivs:\t1\n",
          readlink: async () => "net:[456]",
        }),
        console: {
          log: (value: string) => {
            output = value;
          },
        },
      });
      return output;
    });
    await expect(inspectLinuxHelper(options)).resolves.toMatchObject({ ready: true });
  });

  it.each(["relative/helper", "/usr/../srv/paseo/helper"])(
    "rejects noncanonical explicit path %s",
    async (helperPath) => {
      const { options, run } = fixture();
      await expect(inspectLinuxHelper({ ...options, helperPath })).resolves.toMatchObject({
        ready: false,
      });
      expect(run).not.toHaveBeenCalled();
    },
  );
});
