import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const cli = fileURLToPath(new URL("../../index.ts", import.meta.url));
let home: string;
const tool = {
  id: "order_query",
  type: "python",
  description: "查询订单",
  code: "import sys,json,os\nx=json.load(sys.stdin)\nopen(os.path.join(os.environ['PASEO_SCRIPT_CLI_TEST_HOME'],'executed'),'w').write('yes')\nprint(json.dumps(x))",
  inputSchema: {
    type: "object",
    properties: {
      "order-id": { type: "string" },
      json: { type: "boolean" },
      home: { type: "string" },
      count: { type: "integer", default: 1 },
    },
    required: ["order-id"],
    additionalProperties: false,
  },
  outputSchema: { type: "object" },
};
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "paseo-script-cli-"));
  writeFileSync(join(home, "tools.json"), JSON.stringify({ tools: [tool] }));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
function run(...args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, "tool", "--home", home, ...args], {
    env: { ...process.env, PASEO_HOST: "", PASEO_SCRIPT_CLI_TEST_HOME: home },
    encoding: "utf8",
    timeout: 20000,
  });
}
it("executes a Python tool and preserves business flags, spaces and shell characters", () => {
  const value = "订单 1 $(touch never) ' \"";
  const result = run("order_query", "--order-id", value, "--json", "--home", "business home");
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    "order-id": value,
    json: true,
    home: "business home",
    count: 1,
  });
}, 30000);
it("supports the old separator and generates schema help", () => {
  const result = run("order_query", "--", "--order-id=123", "--count", "2");
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ "order-id": "123", count: 2 });
  const help = run("order_query", "--help");
  expect(help.status, help.stderr).toBe(0);
  expect(help.stdout).toContain("--order-id");
  expect(help.stdout).toContain("查询订单");
}, 30000);
it.each([
  ["--unknown", "x"],
  ["--count", "invalid"],
  ["--count", "2"],
])(
  "rejects invalid arguments without executing the script: %j",
  (...args) => {
    const result = run("order_query", ...args);
    expect(result.status, result.stderr).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBeTruthy();
    expect(existsSync(join(home, "executed"))).toBe(false);
  },
  30000,
);
it("executes Bash and retains legacy argv registrations", () => {
  writeFileSync(
    join(home, "tools.json"),
    JSON.stringify({
      tools: [
        { ...tool, type: "bash", code: 'printf "%s" "$PASEO_TOOL_INPUT"' },
        {
          id: "legacy",
          command: [process.execPath, "-e", "console.log(process.argv.slice(1).join('|'))"],
        },
      ],
    }),
  );
  const bash = run("order_query", "--order-id", "bash");
  expect(bash.status, bash.stderr).toBe(0);
  expect(JSON.parse(bash.stdout)).toMatchObject({ "order-id": "bash" });
  const legacy = run("legacy", "--", "hello world", "--a");
  expect(legacy.status, legacy.stderr).toBe(0);
  expect(legacy.stdout.trim()).toBe("hello world|--a");
}, 30000);

it.each(["SIGINT", "SIGTERM"] as const)(
  "terminates the script when the CLI receives %s",
  async (signal) => {
    writeFileSync(
      join(home, "tools.json"),
      JSON.stringify({
        tools: [
          {
            ...tool,
            code: "import os,time\nopen(os.path.join(os.environ['PASEO_SCRIPT_CLI_TEST_HOME'],'pid'),'w').write(str(os.getpid()))\ntime.sleep(30)",
          },
        ],
      }),
    );
    const watcher = watch(home);
    let deadline: ReturnType<typeof setTimeout>;
    const ready = new Promise<void>((resolve, reject) => {
      deadline = setTimeout(() => reject(new Error("Script startup timed out")), 10000);
      watcher.on("change", () => {
        if (existsSync(join(home, "pid"))) resolve();
      });
    });
    const child = spawn(
      process.execPath,
      ["--import", "tsx", cli, "tool", "--home", home, "order_query", "--order-id", "123"],
      { env: { ...process.env, PASEO_HOST: "", PASEO_SCRIPT_CLI_TEST_HOME: home } },
    );
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.stdout.resume();
    const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
    let scriptPid: number | undefined;
    try {
      await ready;
      scriptPid = Number(readFileSync(join(home, "pid"), "utf8"));
      child.kill(signal);
      expect(await exited, stderr).toBe(signal === "SIGINT" ? 130 : 143);
      expect(() => process.kill(scriptPid!, 0)).toThrow();
    } finally {
      clearTimeout(deadline!);
      watcher.close();
      child.kill("SIGKILL");
      if (scriptPid) {
        try {
          process.kill(scriptPid, "SIGKILL");
        } catch {
          /* Already exited. */
        }
      }
      await exited;
    }
  },
  20000,
);
