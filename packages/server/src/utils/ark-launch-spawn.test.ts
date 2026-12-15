import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { arkLaunchCommand } from "../server/ark/ark-launch-command.js";
import { execCommand, spawnProcess } from "./spawn.js";

describe("Ark launcher process environment", () => {
  const directories: string[] = [];
  afterEach(() => {
    for (const directory of directories) rmSync(directory, { recursive: true, force: true });
    directories.length = 0;
  });

  test("does not pass internal Node mode to the native version command", async () => {
    if (process.platform === "win32") return;
    const directory = mkdtempSync(path.join(tmpdir(), "ark-native-env-"));
    directories.push(directory);
    const bin = path.join(directory, "bin");
    mkdirSync(bin);
    writeFileSync(
      path.join(bin, "codex"),
      '#!/bin/sh\nprintf \'{"node":"%s","args":"%s"}\\n\' "$ELECTRON_RUN_AS_NODE" "$*"\n',
      { mode: 0o755 },
    );
    const [command, ...args] = arkLaunchCommand(directory, "ark-fixture", "codex");
    const result = await execCommand(command!, [...args, "--version"], {
      env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    });
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout.trim())).toEqual({ node: "", args: "--version" });
  });

  test.each(["exec", "spawn"])(
    "%s enables Node mode only for the owned Ark launcher",
    async (mode) => {
      const directory = mkdtempSync(path.join(tmpdir(), "ark-node-mode-"));
      directories.push(directory);
      const sentinel = path.join(directory, "sentinel.mjs");
      writeFileSync(
        sentinel,
        `console.log(JSON.stringify(Object.fromEntries(["ELECTRON_RUN_AS_NODE", "PASEO_DESKTOP_MANAGED", "PASEO_SUPERVISED", "CUSTOM"].map(key => [key, process.env[key] ?? null])))); process.exit(0);`,
      );
      const [command, ...args] = arkLaunchCommand(directory, "fixture", "codex");
      const options = {
        env: {
          PATH: process.env.PATH,
          NODE_OPTIONS: `--import=${pathToFileURL(sentinel).href}`,
          ELECTRON_RUN_AS_NODE: "0",
          PASEO_DESKTOP_MANAGED: "1",
          CUSTOM: "ark",
        },
        envOverlay: { ELECTRON_RUN_AS_NODE: undefined, PASEO_SUPERVISED: "1" },
      };
      let stdout: string;
      if (mode === "exec") {
        const result = await execCommand(command!, args, options);
        expect(result.stderr).toBe("");
        stdout = result.stdout;
      } else {
        const child = spawnProcess(command!, args, options);
        const chunks: Buffer[] = [],
          errors: Buffer[] = [];
        child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk));
        child.stderr?.on("data", (chunk: Buffer) => errors.push(chunk));
        const code = await new Promise<number | null>((resolve, reject) => {
          child.on("error", reject);
          child.on("close", resolve);
        });
        expect(code).toBe(0);
        expect(Buffer.concat(errors).toString()).toBe("");
        stdout = Buffer.concat(chunks).toString();
      }
      expect(JSON.parse(stdout.trim())).toEqual({
        CUSTOM: "ark",
        ELECTRON_RUN_AS_NODE: "1",
        PASEO_DESKTOP_MANAGED: null,
        PASEO_SUPERVISED: null,
      });
      const foreignArgs = [...args];
      foreignArgs[foreignArgs.indexOf("--paseo-home") - 1] = path.join(
        directory,
        "ark-launcher.ts",
      );
      const external = await execCommand(command!, foreignArgs, options);
      expect(JSON.parse(external.stdout.trim()).ELECTRON_RUN_AS_NODE).toBeNull();
    },
  );
});
