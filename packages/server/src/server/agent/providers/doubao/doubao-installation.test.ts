import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { ProviderUpdateReport } from "@getpaseo/plugin/server/provider";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import type { LatestReleaseLookup } from "../release-check.js";
import { DoubaoAgentClient } from "./agent.js";
import { parseDoubaoVersion } from "./doubao-installation.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fakeDoubao(): Promise<{
  argv: [string, string];
  record: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "paseo-doubao-cli-"));
  roots.push(root);
  const script = join(root, "fake-doubao.cjs");
  const record = join(root, "args.json");
  await writeFile(
    script,
    [
      `const fs = require('node:fs');`,
      `const args = process.argv.slice(2);`,
      `if (args.includes('--version')) { console.log('doubao 2.37.2'); process.exit(0); }`,
      `if (args.includes('update')) {`,
      `  fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify(args));`,
      `  console.log('豆包 CLI 2.41.1 已更新');`,
      `  process.exit(0);`,
      `}`,
      `process.stderr.write('unexpected args ' + JSON.stringify(args));`,
      `process.exit(2);`,
    ].join("\n"),
    { mode: 0o755 },
  );
  await chmod(script, 0o755);
  return { argv: [process.execPath, script], record };
}

function doubaoClient(argv: [string, string], lookupLatestRelease: LatestReleaseLookup) {
  return new DoubaoAgentClient({
    logger: createTestLogger(),
    runtimeSettings: { command: { mode: "replace", argv } },
    lookupLatestRelease,
  });
}

function releases(latest: string): LatestReleaseLookup {
  return async () => latest;
}

async function inspect(client: DoubaoAgentClient) {
  return client.installation.inspect?.({ signal: new AbortController().signal });
}

async function check(client: DoubaoAgentClient, installedVersion?: string) {
  return client.installation.checkForUpdates?.({
    installedVersion,
    signal: new AbortController().signal,
  });
}

async function runUpdate(client: DoubaoAgentClient) {
  const output: ProviderUpdateReport[] = [];
  const result = await client.installation.update?.({
    signal: new AbortController().signal,
    report: (event) => output.push(event),
  });
  return { result, output };
}

describe.skipIf(process.platform === "win32")("Doubao installation", () => {
  test("reports version, update availability and runs doubao update", async () => {
    const cli = await fakeDoubao();
    const client = doubaoClient(cli.argv, releases("2.41.1"));

    await expect(inspect(client)).resolves.toEqual({ status: "installed", version: "2.37.2" });
    await expect(check(client, "2.37.2")).resolves.toEqual({
      status: "available",
      versions: ["2.41.1"],
    });

    const { result, output } = await runUpdate(client);
    expect(JSON.parse(await readFile(cli.record, "utf8"))).toEqual(["update"]);
    expect(result).toEqual({
      status: "succeeded",
      message: "Doubao CLI 已更新。新创建的 Agent 将使用新版本；正在运行的 Agent 重启后生效。",
    });
    expect(output).toContainEqual({ type: "stdout", text: "豆包 CLI 2.41.1 已更新\n" });
  });

  test("reports current when the latest release is not newer", async () => {
    const cli = await fakeDoubao();
    const client = doubaoClient(cli.argv, releases("2.37.2"));
    await expect(check(client, "2.37.2")).resolves.toEqual({ status: "current" });
  });

  test("reports a missing CLI", async () => {
    const client = doubaoClient(["/nonexistent/paseo-doubao-cli"], releases("2.41.1"));
    await expect(inspect(client)).resolves.toEqual({ status: "not_installed" });
    await expect(runUpdate(client)).resolves.toMatchObject({
      result: { status: "failed", message: "Doubao is not installed" },
    });
  });
});

describe("Doubao version output", () => {
  test("reads the doubao version label", () => {
    expect(parseDoubaoVersion("doubao 2.37.2\n")).toBe("2.37.2");
    expect(parseDoubaoVersion("cux 0.4.1")).toBeUndefined();
  });
});
