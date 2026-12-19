import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import type { ProviderUpdateReport } from "@getpaseo/plugin/server/provider";
import { TraeACPAgentClient } from "./trae-acp-agent.js";
import { parseTraeCliVersion, readTraeCliUpdateCheck } from "./trae-installation.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fakeTraeCli(): Promise<{ dir: string; executable: string; record: string }> {
  const dir = await mkdtemp(join(tmpdir(), "paseo-trae-cli-"));
  roots.push(dir);
  const executable = join(dir, "traecli");
  const record = join(dir, "args.json");
  await writeFile(
    executable,
    [
      `#!${process.execPath}`,
      `const fs = require('node:fs');`,
      `const args = process.argv.slice(2);`,
      `if (args[0] === '--version') {`,
      `  console.log('traecli 0.210.1-alpha.3');`,
      `  console.log('installation: internal');`,
      `  process.exit(0);`,
      `}`,
      `if (args[0] === 'update' && args[1] === 'check') {`,
      `  console.log('Current TRAE CLI version: 0.210.1-alpha.3');`,
      `  console.log('Latest TRAE CLI version:  0.225.0-alpha.1');`,
      `  console.log('Channel:               alpha');`,
      `  console.log('Status:                update available');`,
      `  process.exit(0);`,
      `}`,
      `if (args[0] === 'update') {`,
      `  fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify(args));`,
      `  console.log('updated');`,
      `  process.exit(0);`,
      `}`,
      `process.stderr.write('unexpected args ' + JSON.stringify(args));`,
      `process.exit(2);`,
    ].join("\n"),
    { mode: 0o755 },
  );
  await chmod(executable, 0o755);
  return { dir, executable, record };
}

function traeClient(command: [string, ...string[]], env?: Record<string, string>) {
  return new TraeACPAgentClient({
    logger: createTestLogger(),
    command,
    env,
    providerId: "traecli",
    label: "TRAE CLI",
  });
}

async function runUpdate(client: TraeACPAgentClient) {
  const output: ProviderUpdateReport[] = [];
  const result = await client.installation.update?.({
    signal: new AbortController().signal,
    report: (event) => output.push(event),
  });
  return { result, output };
}

async function check(client: TraeACPAgentClient, installedVersion?: string) {
  return client.installation.checkForUpdates?.({
    installedVersion,
    signal: new AbortController().signal,
  });
}

describe.skipIf(process.platform === "win32")("TRAE CLI installation", () => {
  test("reports version, update availability and runs the CLI updater without ACP args", async () => {
    const cli = await fakeTraeCli();
    const client = traeClient([cli.executable, "acp", "serve"]);

    await expect(
      client.installation.inspect?.({ signal: new AbortController().signal }),
    ).resolves.toEqual({ status: "installed", version: "0.210.1-alpha.3" });

    await expect(check(client, "0.210.1-alpha.3")).resolves.toEqual({
      status: "available",
      versions: ["0.225.0-alpha.1"],
    });

    const { result, output } = await runUpdate(client);
    expect(JSON.parse(await readFile(cli.record, "utf8"))).toEqual(["update"]);
    expect(result).toEqual({
      status: "succeeded",
      message: "TRAE CLI 已更新。新创建的 Agent 将使用新版本；正在运行的 Agent 重启后生效。",
    });
    expect(output).toContainEqual({ type: "stdout", text: "updated\n" });
  });

  test("finds traecli on the Provider PATH when the command is a launcher", async () => {
    const cli = await fakeTraeCli();
    const client = traeClient(
      [process.execPath, "ark-launcher.js", "--agent", "traecli", "--", "acp", "serve"],
      { PATH: `${cli.dir}:${process.env.PATH ?? ""}` },
    );

    await expect(
      client.installation.inspect?.({ signal: new AbortController().signal }),
    ).resolves.toEqual({ status: "installed", version: "0.210.1-alpha.3" });
  });

  test("reports a missing CLI", async () => {
    const client = traeClient(["/nonexistent/paseo-traecli/traecli", "acp", "serve"]);
    await expect(
      client.installation.inspect?.({ signal: new AbortController().signal }),
    ).resolves.toEqual({ status: "not_installed" });
    await expect(check(client, "0.210.1-alpha.3")).resolves.toEqual({
      status: "unknown",
      message: "未安装 TRAE CLI",
    });
    await expect(runUpdate(client)).resolves.toMatchObject({
      result: { status: "failed", message: "未安装 TRAE CLI" },
    });
  });
});

describe("TRAE update check output", () => {
  test("reads version and up-to-date answers", () => {
    expect(
      readTraeCliUpdateCheck(
        [
          "Current TRAE CLI version: 0.210.1-alpha.3",
          "Latest TRAE CLI version:  0.210.1-alpha.3",
          "Status:                up to date",
        ].join("\n"),
        "0.210.1-alpha.3",
      ),
    ).toEqual({ status: "current" });
    expect(
      readTraeCliUpdateCheck("Current TRAE CLI version: 0.210.1-alpha.3\nStatus: up to date"),
    ).toEqual({ status: "current" });
  });

  test("reports unreadable answers", () => {
    expect(readTraeCliUpdateCheck("network unreachable", "0.210.1-alpha.3")).toEqual({
      status: "unknown",
      message: "network unreachable",
    });
  });
});

describe("TRAE version output", () => {
  test("ignores secondary installation lines", () => {
    expect(parseTraeCliVersion("traecli 0.210.1-alpha.3\ninstallation: internal")).toBe(
      "0.210.1-alpha.3",
    );
    expect(parseTraeCliVersion("cux 0.4.1")).toBeUndefined();
  });
});
