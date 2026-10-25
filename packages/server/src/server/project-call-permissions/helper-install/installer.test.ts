import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareLinuxHelperInstall, type LinuxHelperInstallDependencies } from "./installer.js";
import { HelperInstallCleanupError } from "./service.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-helper-install-test-"));
  directories.push(directory);
  const compile = vi.fn(
    async (_file: string, args: string[], _options: { signal?: AbortSignal }) => {
      await writeFile(args[args.indexOf("-o") + 1]!, "compiled helper");
    },
  );
  const dependencies: LinuxHelperInstallDependencies = {
    platform: "linux",
    readOsRelease: () => "ID=debian\n",
    arch: "x64",
    uid: 1000,
    temporaryRoot: directory,
    compile,
  };
  return { directory, dependencies, compile };
}

describe("prepareLinuxHelperInstall", () => {
  it("compiles as the caller in private tmp and returns only a fixed sudo transaction", async () => {
    const { dependencies, compile } = await fixture();
    const prepared = await prepareLinuxHelperInstall({}, dependencies);
    expect((await stat(prepared.directory)).mode & 0o777).toBe(0o700);
    expect(prepared.command).toBe("/usr/bin/sudo");
    expect(prepared.args.slice(0, 9)).toEqual([
      "-k",
      "-p",
      "安装 Paseo 网络 helper，请输入当前用户密码：",
      "-u",
      "root",
      "--",
      "/usr/bin/python3",
      "-I",
      "-c",
    ]);
    expect(prepared.args[9]).toBe(
      await readFile(new URL("./resources/install-helper.py", import.meta.url), "utf8"),
    );
    const binary = path.join(prepared.directory, "paseo-network-helper");
    expect(prepared.args.slice(10)).toEqual([
      binary,
      createHash("sha256")
        .update(await readFile(binary))
        .digest("hex"),
    ]);
    expect(compile).toHaveBeenCalledTimes(1);
    expect(compile.mock.calls[0]?.[0]).toBe("cc");
    expect(compile.mock.calls[0]?.[1]).toEqual([
      "-std=c11",
      "-O2",
      "-D_FORTIFY_SOURCE=2",
      "-fstack-protector-strong",
      "-fPIE",
      "-pie",
      "-Wall",
      "-Wextra",
      "-Werror",
      "-Wl,-z,relro",
      "-Wl,-z,now",
      path.join(prepared.directory, "paseo-network-helper.c"),
      "-o",
      binary,
    ]);
    expect(await readFile(path.join(prepared.directory, "paseo-network-helper.c"), "utf8")).toBe(
      await readFile(
        new URL(
          "../../../../../desktop/native/network-helper/linux/paseo-network-helper.c",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    await prepared.cleanup();
    await expect(stat(prepared.directory)).rejects.toMatchObject({ code: "ENOENT" });
    await prepared.cleanup();
  });

  it.each([
    { platform: "darwin" as const },
    { readOsRelease: () => "ID=ubuntu\nID_LIKE=debian\n" },
    { arch: "ia32" },
    { uid: 0 },
  ])(
    "refuses unsupported hosts and root compilation before creating artifacts",
    async (override) => {
      const { directory, dependencies, compile } = await fixture();
      await expect(
        prepareLinuxHelperInstall({}, { ...dependencies, ...override }),
      ).rejects.toThrow();
      expect(compile).not.toHaveBeenCalled();
      expect(await readdir(directory)).toEqual([]);
    },
  );

  it("reports a missing compiler in Chinese and removes temporary artifacts", async () => {
    const { directory, dependencies, compile } = await fixture();
    compile.mockRejectedValueOnce(Object.assign(new Error("spawn cc ENOENT"), { code: "ENOENT" }));
    await expect(prepareLinuxHelperInstall({}, dependencies)).rejects.toThrow("编译器");
    expect(await readdir(directory)).toEqual([]);
  });

  it("bounds compiler diagnostics and cleans up on failure", async () => {
    const { directory, dependencies, compile } = await fixture();
    compile.mockRejectedValueOnce(
      Object.assign(new Error("compile failed"), { stderr: "x".repeat(50_000) }),
    );
    const error = await prepareLinuxHelperInstall({}, dependencies).catch(
      (failure: Error) => failure,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message.length).toBeLessThan(5000);
    expect(await readdir(directory)).toEqual([]);
  });

  it("honors cancellation before compiling", async () => {
    const { directory, dependencies, compile } = await fixture();
    const controller = new AbortController();
    controller.abort();
    await expect(
      prepareLinuxHelperInstall({ signal: controller.signal }, dependencies),
    ).rejects.toThrow();
    expect(compile).not.toHaveBeenCalled();
    expect(await readdir(directory)).toEqual([]);
  });

  it("preserves cleanup ownership when compilation and its immediate cleanup both fail", async () => {
    const { dependencies, compile } = await fixture();
    compile.mockRejectedValueOnce(new Error("compile failed"));
    const cleanup = vi.fn(async () => {
      throw new Error("EACCES");
    });
    const failure = await prepareLinuxHelperInstall({}, { ...dependencies, cleanup }).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(HelperInstallCleanupError);
    await expect((failure as HelperInstallCleanupError).cleanup()).rejects.toThrow("EACCES");
    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it("passes cancellation to the compiler and removes artifacts after an aborted build", async () => {
    const { directory, dependencies, compile } = await fixture();
    const controller = new AbortController();
    compile.mockImplementationOnce(async () => {
      controller.abort();
    });
    await expect(
      prepareLinuxHelperInstall({ signal: controller.signal }, dependencies),
    ).rejects.toThrow();
    expect(compile.mock.calls[0]?.[2]).toMatchObject({ signal: controller.signal });
    expect(await readdir(directory)).toEqual([]);
  });
});

const transactionHarness = String.raw`
import hashlib, json, os, secrets, signal, stat, sys, tempfile
from unittest.mock import patch

script, scenario = sys.argv[1:]
with tempfile.TemporaryDirectory(prefix="paseo-root-transaction-test-") as root:
    os.chmod(root, 0o755)
    target_dir = os.path.join(root, "usr/local/libexec/paseo")
    os.makedirs(target_dir)
    target = os.path.join(target_dir, "paseo-network-helper")
    with open(target, "wb") as file:
        file.write(b"old helper")
    source = os.path.join(root, "compiled")
    with open(source, "wb") as file:
        file.write(b"new helper")
    digest = hashlib.sha256(b"new helper").hexdigest()
    if scenario == "digest":
        digest = "0" * 64
    if scenario == "writable":
        os.chmod(os.path.join(root, "usr/local"), 0o777)
    if scenario == "symlink":
        os.rename(os.path.join(root, "usr/local"), os.path.join(root, "usr/real"))
        os.symlink("real", os.path.join(root, "usr/local"))
    if scenario == "source_symlink":
        os.symlink(source, source + ".link")
        source += ".link"
    if scenario == "fifo":
        os.remove(source)
        os.mkfifo(source)
    if scenario == "target_symlink":
        os.rename(target, target + ".old")
        os.symlink("paseo-network-helper.old", target)
    if scenario == "collision":
        with open(os.path.join(target_dir, ".paseo-network-helper-collision"), "wb") as file:
            file.write(b"preexisting root file")
    if scenario == "new_directories":
        os.remove(target)
        os.rmdir(target_dir)
        os.rmdir(os.path.dirname(target_dir))
    original_open, original_fstat, original_stat = os.open, os.fstat, os.stat
    original_chmod, original_replace = os.fchmod, os.replace
    events = []
    def root_owned(info):
        values = list(info)
        values[4] = values[5] = 0
        if scenario == "owner" and stat.S_ISDIR(info.st_mode):
            values[4] = 1000
        return os.stat_result(values)
    def open_fd(name, flags, *args, **kwargs):
        if name == "/":
            name = root
        return original_open(name, flags, *args, **kwargs)
    def chmod(fd, mode):
        events.append(["chmod", mode])
        if scenario == "terminate":
            os.kill(os.getpid(), signal.SIGTERM)
        if scenario == "chmod":
            raise PermissionError("chmod failed")
        return original_chmod(fd, mode)
    def replace(*args, **kwargs):
        events.append(["rename"])
        if scenario == "rename":
            raise OSError("rename failed")
        return original_replace(*args, **kwargs)
    error = None
    with patch.object(os, "getuid", return_value=0), patch.object(os, "geteuid", return_value=0), \
         patch.object(os, "open", side_effect=open_fd), \
         patch.object(os, "fstat", side_effect=lambda fd: root_owned(original_fstat(fd))), \
         patch.object(os, "stat", side_effect=lambda *a, **kw: root_owned(original_stat(*a, **kw))), \
         patch.object(os, "fchown", side_effect=lambda fd, uid, gid: events.append(["chown", uid, gid])), \
         patch.object(os, "fchmod", side_effect=chmod), patch.object(os, "replace", side_effect=replace), \
         patch.object(secrets, "token_hex", return_value="collision"), \
         patch.object(sys, "argv", ["-c", source, digest]):
        try:
            exec(compile(script, "<trusted-install-transaction>", "exec"), {"__name__": "__main__"})
        except (Exception, SystemExit) as exc:
            error = str(exc)
    with open(target, "rb") as file:
        content = file.read().decode()
    leftovers = [name for name in os.listdir(target_dir) if name != "paseo-network-helper"]
    print(json.dumps({"error": error, "content": content, "events": events, "leftovers": leftovers,
                      "mode": os.stat(target).st_mode & 0o7777}))
`;

describe("trusted root install transaction (unprivileged filesystem sandbox)", () => {
  it.each([
    "success",
    "new_directories",
    "digest",
    "writable",
    "symlink",
    "source_symlink",
    "fifo",
    "owner",
    "chmod",
    "rename",
    "target_symlink",
    "collision",
    "terminate",
  ])("handles %s without writing to the actual system", async (scenario) => {
    const script = await readFile(
      new URL("./resources/install-helper.py", import.meta.url),
      "utf8",
    );
    const { stdout } = await promisify(execFile)(
      "/usr/bin/python3",
      ["-I", "-c", transactionHarness, script, scenario],
      { timeout: 5000 },
    );
    const result = JSON.parse(stdout.trim());
    if (scenario === "success" || scenario === "new_directories") {
      expect(result.error).toBeNull();
      expect(result.content).toBe("new helper");
      expect(result.mode).toBe(0o4755);
      const chown = result.events.findIndex((event: unknown[]) => event[0] === "chown");
      const chmod = result.events.findIndex(
        (event: unknown[]) => event[0] === "chmod" && event[1] === 0o4755,
      );
      const rename = result.events.findIndex((event: unknown[]) => event[0] === "rename");
      expect(chown).toBeGreaterThanOrEqual(0);
      expect(chmod).toBeGreaterThan(chown);
      expect(rename).toBeGreaterThan(chmod);
    } else {
      expect(result.error).not.toBeNull();
      expect(result.content).toBe("old helper");
    }
    const expectedLeftovers: Record<string, string[]> = {
      target_symlink: ["paseo-network-helper.old"],
      collision: [".paseo-network-helper-collision"],
    };
    expect(result.leftovers).toEqual(expectedLeftovers[scenario] ?? []);
  });
});
