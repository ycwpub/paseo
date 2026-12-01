import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUILTIN_CLI_TOOLS } from "@getpaseo/protocol/tools/cli-tool-catalog";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const cliPath = fileURLToPath(new URL("../../index.ts", import.meta.url));
let home: string;

function runCli(...args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", cliPath, ...args], {
    encoding: "utf8",
    env: { ...process.env, PASEO_HOME: home },
    input: "fixture stdin\n",
    timeout: 20000,
  });
}

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "paseo-tool-catalog-")));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("local CLI tool catalog", () => {
  it("lists built-in and configured tools as JSON without running the configured command", () => {
    writeFileSync(
      join(home, "tools.json"),
      JSON.stringify({
        tools: [
          {
            id: "summary",
            name: "Project summary",
            description: "Print a project summary",
            command: ["paseo-tool-that-does-not-exist"],
            usage: "paseo tool summary -- /path/to/project",
            requirements: ["Node.js"],
          },
        ],
      }),
    );

    const result = runCli("tool", "ls", "--json");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual({
      tools: [
        {
          id: "pull-master",
          name: "pull-master",
          description: expect.any(String),
          source: "builtin",
          command: "paseo tool pull-master",
          usage: "paseo tool pull-master <directory> [--remote <name>] [--json]",
          requirements: ["Python 3", "Git"],
        },
        {
          id: "usage",
          name: "usage",
          description: expect.any(String),
          source: "builtin",
          command: "paseo tool usage",
          usage: expect.any(String),
          requirements: [],
        },
        {
          id: "summary",
          name: "Project summary",
          description: "Print a project summary",
          source: "custom",
          command: "paseo tool summary",
          usage: "paseo tool summary -- /path/to/project",
          requirements: ["Node.js"],
        },
      ],
      configPath: join(home, "tools.json"),
      configError: null,
    });
  }, 30000);

  it("executes direct argv and inherits stdio without consuming tool flags after --", () => {
    const configuredArgs = ["configured argument", ""];
    const forwardedArgs = [
      "two words",
      "",
      "$(echo injected)",
      "a;b",
      "quote\"'\\tail",
      "--json",
      "--home",
      "child home",
      "--other=value",
    ];
    writeFileSync(
      join(home, "tools.json"),
      JSON.stringify({
        tools: [
          {
            id: "echo-args",
            command: [
              process.execPath,
              "-e",
              "const fs = require('node:fs'); console.log(JSON.stringify({args: process.argv.slice(1), stdin: fs.readFileSync(0, 'utf8')})); process.stderr.write('child stderr\\n');",
              "--",
              ...configuredArgs,
            ],
          },
        ],
      }),
    );

    const result = runCli("tool", "echo-args", "--", ...forwardedArgs);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      args: [...configuredArgs, ...forwardedArgs],
      stdin: "fixture stdin\n",
    });
    expect(result.stderr).toBe("child stderr\n");
  }, 30000);

  it("preserves a configured process exit code of 7", () => {
    writeFileSync(
      join(home, "tools.json"),
      JSON.stringify({
        tools: [{ id: "exit-seven", command: [process.execPath, "-e", "process.exit(7)"] }],
      }),
    );
    const result = runCli("tool", "exit-seven");
    expect(result.status, result.stderr).toBe(7);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
  }, 30000);

  it("reports an unknown ID and points to catalog discovery", () => {
    const result = runCli("tool", "missing-tool");
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("missing-tool");
    expect(result.stderr).toContain("paseo tool ls");
  }, 30000);

  it("reports the tool ID and OS error when the executable does not exist", () => {
    writeFileSync(
      join(home, "tools.json"),
      JSON.stringify({
        tools: [{ id: "bad-executable", command: [join(home, "missing executable")] }],
      }),
    );
    const result = runCli("tool", "bad-executable");
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("bad-executable");
    expect(result.stderr).toContain("ENOENT");
  }, 30000);

  it("refuses custom execution with a clear configuration diagnostic", () => {
    writeFileSync(join(home, "tools.json"), "{ invalid JSON");
    const result = runCli("tool", "summary");
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(join(home, "tools.json"));
    expect(result.stderr).toContain("配置");
  }, 30000);

  it.each(["before", "after"])(
    "honors --home %s list instead of PASEO_HOME",
    (position) => {
      const explicitHome = join(home, "explicit home");
      const args = ["tool", "--home", explicitHome, "list", "--json"];
      if (position === "after") args.splice(1, 3, "list", "--home", explicitHome);
      const result = runCli(...args);
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        configPath: join(explicitHome, "tools.json"),
        configError: null,
        tools: [
          expect.objectContaining({ id: "pull-master", source: "builtin" }),
          expect.objectContaining({ id: "usage", source: "builtin" }),
        ],
      });
    },
    30000,
  );

  it("retains built-in listing and execution when tools.json is invalid", () => {
    writeFileSync(join(home, "tools.json"), "{ invalid JSON");
    const listing = runCli("tool", "ls", "--json");
    expect(listing.status, listing.stderr).toBe(0);
    expect(JSON.parse(listing.stdout)).toMatchObject({
      tools: [
        expect.objectContaining({ id: "pull-master", source: "builtin" }),
        expect.objectContaining({ id: "usage", source: "builtin" }),
      ],
      configError: expect.stringContaining("配置"),
    });
    const execution = runCli("tool", "pull-master", home, "--json");
    expect(execution.status, execution.stderr).toBe(0);
    expect(JSON.parse(execution.stdout)).toMatchObject({
      directory: home,
      remote: "origin",
      total: 0,
      repositories: [],
    });
  }, 30000);

  it("renders built-in help with shared descriptions and defaults", () => {
    const metadata = BUILTIN_CLI_TOOLS[0];
    const result = runCli("tool", metadata.id, "--help");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(metadata.description);
    for (const argument of metadata.arguments) {
      expect(result.stdout).toContain(argument.description);
    }
    for (const option of metadata.options) {
      expect(result.stdout).toContain(option.flags);
      expect(result.stdout).toContain(option.description);
      if ("defaultValue" in option) {
        expect(result.stdout).toContain(`default: "${option.defaultValue}"`);
      }
    }
  }, 30000);

  it("shows source, invocation, usage, requirements and config diagnostics in human output", () => {
    writeFileSync(join(home, "tools.json"), "{ invalid JSON");
    const result = runCli("tool", "list");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(join(home, "tools.json"));
    expect(result.stdout).toContain("配置");
    expect(result.stdout).toContain("内置");
    expect(result.stdout).toContain("paseo tool pull-master");
    expect(result.stdout).toContain("paseo tool pull-master <directory>");
    expect(result.stdout).toContain("Python 3, Git");
  }, 30000);
});
