import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execCommand } from "@getpaseo/plugin/server";
import { afterEach, expect, test } from "vitest";
import { createManagedHerdr } from "./managed.js";
import { managedOperation } from "../shared/managed.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

async function fixture() {
  const home = await mkdtemp("/private/tmp/herdr-managed-");
  let binary: Buffer = Buffer.from("#!/bin/sh\nprintf 'herdr 0.9.5\\n'\n");
  let checksum = createHash("sha256").update(binary).digest("hex");
  let assetName = "herdr";
  let version = "0.9.5";
  let holdDownload = false;
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url!);
    if (req.url === "/latest.json") {
      res.end(
        JSON.stringify({
          version,
          assets: { "macos-aarch64": `${origin}/${assetName}` },
          sha256: { "macos-aarch64": checksum },
        }),
      );
    } else if (holdDownload) {
      res.writeHead(200);
      res.flushHeaders();
      req.on("close", () => res.end());
    } else res.end(binary);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No fixture port");
  const origin = `http://127.0.0.1:${address.port}`;
  cleanups.push(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  });
  const managed = createManagedHerdr({
    home,
    platform: "darwin",
    arch: "arm64",
    manifestUrl: `${origin}/latest.json`,
  });
  const context = { signal: new AbortController().signal };
  return {
    managed,
    context,
    requests,
    home,
    setAsset(bytes: Buffer, name = "herdr") {
      binary = bytes;
      assetName = name;
      checksum = createHash("sha256").update(binary).digest("hex");
    },
    setVersion(value: string) {
      version = value;
    },
    holdDownload() {
      holdDownload = true;
    },
    corrupt() {
      checksum = "0".repeat(64);
    },
    breakExecutable() {
      binary = Buffer.from("#!/bin/sh\nexit 1\n");
      checksum = createHash("sha256").update(binary).digest("hex");
    },
  };
}

test("construction and inspect do not download; explicit install verifies a real executable", async () => {
  const f = await fixture();
  expect(await f.managed.installation.inspect!(f.context)).toEqual({ status: "not_installed" });
  expect(f.requests).toEqual([]);
  await f.managed.run("install", f.context);
  expect(await f.managed.installation.inspect!(f.context)).toEqual({
    status: "installed",
    version: "0.9.5",
  });
  expect(
    await f.managed.installation.checkForUpdates!({ ...f.context, installedVersion: "0.9.5" }),
  ).toEqual({ status: "current" });
  expect(f.requests).toEqual(["/latest.json", "/herdr", "/latest.json"]);
});

test("managed RPC requires explicit confirmation", () => {
  expect(() => managedOperation.input.parse({ operation: "install" })).toThrow();
  expect(() => managedOperation.input.parse({ operation: "repair", confirm: false })).toThrow();
  expect(managedOperation.input.parse({ operation: "update", confirm: true })).toEqual({
    operation: "update",
    confirm: true,
  });
});

test("cancellation during download preserves the old binary and releases the lock", async () => {
  const f = await fixture();
  await f.managed.run("install", f.context);
  const original = await readFile(f.managed.path);
  f.holdDownload();
  const controller = new AbortController();
  const pending = f.managed.run("repair", { signal: controller.signal });
  const assertion = expect(pending).rejects.toThrow();
  await expect.poll(() => f.requests.filter((request) => request === "/herdr").length).toBe(2);
  controller.abort();
  await assertion;
  expect(await readFile(f.managed.path)).toEqual(original);
  await expect(
    f.managed.run("update", {
      ...f.context,
      launch: { command: "/external/herdr", args: [], env: {}, resolved: true },
    }),
  ).rejects.toThrow(/managed/);
});

test("checksum and executable failures preserve the installed binary; repair is explicit", async () => {
  const f = await fixture();
  await f.managed.run("install", f.context);
  const original = await readFile(f.managed.path);
  f.corrupt();
  await expect(f.managed.run("repair", f.context)).rejects.toThrow(/checksum/i);
  expect(await readFile(f.managed.path)).toEqual(original);
  f.breakExecutable();
  await expect(f.managed.run("repair", f.context)).rejects.toThrow(/self-check/i);
  expect(await readFile(f.managed.path)).toEqual(original);
});

test("update refuses external binaries and cancellation performs no download", async () => {
  const f = await fixture();
  await expect(
    f.managed.installation.update!({
      ...f.context,
      launch: { command: "/usr/bin/herdr", args: [], env: {}, resolved: true },
      report() {},
    }),
  ).rejects.toThrow(/managed/i);
  const controller = new AbortController();
  controller.abort();
  await expect(f.managed.run("install", { signal: controller.signal })).rejects.toThrow();
  expect(f.requests).toEqual([]);
});

test("repair replaces a broken managed binary after version validation", async () => {
  const f = await fixture();
  await f.managed.run("install", f.context);
  await writeFile(f.managed.path, "#!/bin/sh\nexit 1\n");
  await f.managed.run("repair", f.context);
  expect(await f.managed.installation.inspect!(f.context)).toEqual({
    status: "installed",
    version: "0.9.5",
  });
});

test("provider SDK update replaces only its managed executable and reports progress", async () => {
  const f = await fixture();
  await f.managed.run("install", f.context);
  const messages: unknown[] = [];
  const result = await f.managed.installation.update!({
    ...f.context,
    launch: { command: f.managed.path, args: [], env: {}, resolved: true },
    report: (event) => messages.push(event),
  });
  expect(result.status).toBe("succeeded");
  expect(messages).toContainEqual({
    type: "message",
    text: "Downloading Herdr 0.9.5 for macos-aarch64",
  });
  expect(await f.managed.installation.inspect!(f.context)).toMatchObject({ version: "0.9.5" });
});

test("concurrent explicit installs cannot pass the operation lock", async () => {
  const f = await fixture();
  const results = await Promise.allSettled([
    f.managed.run("install", f.context),
    f.managed.run("install", f.context),
  ]);
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(results.find((result) => result.status === "rejected")).toMatchObject({
    reason: expect.objectContaining({ message: expect.stringMatching(/in progress/) }),
  });
  expect(f.requests).toEqual(["/latest.json", "/herdr"]);
});

test.each(["tar.gz", "zip"])(
  "checksummed %s fixture is extracted without writing archive paths",
  async (extension) => {
    const f = await fixture();
    const nested = join(f.home, "fixture", "release");
    await mkdir(nested, { recursive: true });
    await writeFile(join(nested, "herdr"), "#!/bin/sh\nprintf 'herdr 0.9.5\\n'\n");
    const archive = join(f.home, `herdr.${extension}`);
    await execCommand(
      extension === "zip" ? "zip" : "tar",
      extension === "zip" ? [archive, "release/herdr"] : ["-czf", archive, "release/herdr"],
      { cwd: join(f.home, "fixture") },
    );
    f.setAsset(await readFile(archive), `herdr.${extension}`);
    await f.managed.run("install", f.context);
    expect(await f.managed.installation.inspect!(f.context)).toMatchObject({ version: "0.9.5" });
  },
);

test("managed operations reject symlinked destination directories", async () => {
  const f = await fixture();
  const external = join(f.home, "external");
  await mkdir(external);
  await symlink(external, join(f.home, ".paseo"));
  await expect(f.managed.run("install", f.context)).rejects.toThrow(/symlink/i);
});

test("explicit command names resolve from PATH; directories are not executables", async () => {
  const f = await fixture();
  const bin = join(f.home, "custom-bin");
  await mkdir(bin);
  const custom = join(bin, "custom-herdr");
  await writeFile(custom, "#!/bin/sh\nprintf 'herdr 0.9.5\\n'\n", { mode: 0o755 });
  const launch = { command: "custom-herdr", args: [], env: { PATH: bin }, resolved: true };
  expect(await f.managed.resolveBinary({ ...f.context, launch })).toBe(custom);
  expect(
    await f.managed.resolveBinary({ ...f.context, launch: { ...launch, command: bin } }),
  ).toBeUndefined();
  expect(f.requests).toEqual([]);
});

test.each([
  ["0.9.5-beta.2", "0.9.5", "available"],
  ["0.9.5", "0.9.5-beta.2", "current"],
  ["0.9.5-beta.2", "0.9.5-beta.10", "available"],
  ["0.9.5+local", "0.9.5", "current"],
])("version comparison %s to %s yields %s", async (current, latest, status) => {
  const f = await fixture();
  f.setVersion(latest);
  expect(
    await f.managed.installation.checkForUpdates!({ ...f.context, installedVersion: current }),
  ).toMatchObject({ status });
});
