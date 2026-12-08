import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { watch } from "node:fs";
import { getEventListeners } from "node:events";
import { access, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  parseScriptToolArgs,
  runScriptTool,
  validateScriptTool,
} from "./custom-script-tool-runner.js";

type ScriptTool = Parameters<typeof validateScriptTool>[0];

function tool(overrides: Partial<ScriptTool> = {}): ScriptTool {
  return {
    id: "echo_input",
    description: "Echo JSON input",
    type: "python" as const,
    code: "import json,sys; print(json.dumps(json.load(sys.stdin)))",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", default: "hello" },
        mode: { type: "string", enum: ["fast", "slow"] },
      },
    },
    outputSchema: { type: "object" },
    ...overrides,
  };
}

describe("validateScriptTool", () => {
  it("accepts object input with properties and a scalar output schema", () => {
    expect(() => validateScriptTool({ ...tool(), outputSchema: { type: "number" } })).not.toThrow();
  });

  it.each([
    {},
    { type: "string", properties: {} },
    { type: "object" },
    { type: "object", properties: [] },
  ])("rejects input without an object root and properties: %j", (inputSchema) => {
    expect(() => validateScriptTool({ ...tool(), inputSchema })).toThrow(/inputSchema/);
  });

  it("rejects malformed schemas rather than ignoring unknown keywords", () => {
    expect(() =>
      validateScriptTool({ ...tool(), outputSchema: { type: "string", misspelledKeyword: true } }),
    ).toThrow(/outputSchema/);
  });

  it("rejects external references even with an otherwise unused definition", () => {
    expect(() =>
      validateScriptTool({
        ...tool(),
        outputSchema: { $defs: { unused: { $ref: "https://example.invalid/schema.json" } } },
      }),
    ).toThrow(/external.*reference/i);
  });

  it("supports local references without interpreting example data as schemas", () => {
    expect(() =>
      validateScriptTool({
        ...tool(),
        outputSchema: {
          $defs: { value: { type: "string" } },
          $ref: "#/$defs/value",
          examples: [{ $ref: "https://example.invalid/literal-data" }],
        },
      }),
    ).not.toThrow();
  });

  it.each([0, 999, 600001, 1000.5, Number.NaN])("rejects timeoutMs %s", (timeoutMs) => {
    expect(() => validateScriptTool({ ...tool(), timeoutMs })).toThrow(/timeoutMs/);
  });

  it("rejects async validators", () => {
    expect(() => validateScriptTool({ ...tool(), outputSchema: { $async: true } })).toThrow(
      /async/i,
    );
  });

  it("reserves the help flag for CLI help", () => {
    expect(() =>
      validateScriptTool(
        tool({ inputSchema: { type: "object", properties: { help: { type: "boolean" } } } }),
      ),
    ).toThrow(/help.*reserved/i);
  });
});

it("parses nullable strings as strings unless explicitly passed JSON null", () => {
  const definition = tool({
    inputSchema: {
      type: "object",
      properties: { text: { type: ["string", "null"] } },
    },
  });
  expect(parseScriptToolArgs(definition, ["--text", "abc"])).toEqual({ text: "abc" });
  expect(parseScriptToolArgs(definition, ["--text", "123"])).toEqual({ text: "123" });
  expect(parseScriptToolArgs(definition, ["--text", "null"])).toEqual({ text: null });
});

it("returns on timeout even if an escaped descendant keeps output pipes open", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "paseo-script-escaped-"));
  const running = runScriptTool(
    tool({
      timeoutMs: 1000,
      code: [
        "import subprocess,sys,time",
        "p=subprocess.Popen([sys.executable,'-c','import time;time.sleep(30)'],start_new_session=True)",
        "open('escaped.pid','w').write(str(p.pid))",
        "time.sleep(30)",
      ].join("\n"),
    }),
    {},
    { cwd },
  );
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      running,
      new Promise<null>((resolve) => {
        deadline = setTimeout(() => resolve(null), 2000);
      }),
    ]);
    expect(result).toMatchObject({ exitCode: 2, error: expect.stringMatching(/timed out/) });
  } finally {
    if (deadline) clearTimeout(deadline);
    const pid = Number(await readFile(join(cwd, "escaped.pid"), "utf8"));
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* Already exited. */
    }
    await running;
    await rm(cwd, { recursive: true, force: true });
  }
}, 10000);

describe("runScriptTool", () => {
  it.each(["bash", "python"] as const)(
    "delivers validated JSON through stdin and environment to a real %s process",
    async (type) => {
      const code =
        type === "bash"
          ? 'input=$(cat); test "$input" = "$PASEO_TOOL_INPUT" || exit 9; printf \'%s\\n\' "$input"; printf \'log line\\n\' >&2'
          : 'import json,os,sys; data=json.load(sys.stdin); assert data == json.loads(os.environ["PASEO_TOOL_INPUT"]); print(json.dumps(data,separators=(",",":"))); print("log line",file=sys.stderr)';
      const result = await runScriptTool(tool({ type, code }), { text: "hello world" });
      expect(result).toEqual({
        output: { text: "hello world" },
        stdout: '{"text":"hello world"}\n',
        stderr: "log line\n",
        exitCode: 0,
        error: null,
      });
    },
  );

  it("applies defaults without mutating input and honors cwd", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "paseo-script-cwd-"));
    try {
      const input = {};
      const result = await runScriptTool(
        tool({
          code: 'import json,sys,os; data=json.load(sys.stdin); data["cwd"]=os.getcwd(); print(json.dumps(data))',
        }),
        input,
        { cwd },
      );
      expect(result).toMatchObject({
        output: { text: "hello", cwd: await realpath(cwd) },
        exitCode: 0,
        error: null,
      });
      expect(input).toEqual({});
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it.each(["bash", "python"] as const)(
    "does not interpolate special characters in %s",
    async (type) => {
      const cwd = await mkdtemp(join(tmpdir(), "paseo-script-injection-"));
      try {
        const marker = join(cwd, "injected");
        const text = `$(touch "${marker}"); 'quotes' \`touch "${marker}"\` &\n$HOME\\path`;
        const code =
          type === "bash"
            ? 'cat; printf "\\n"'
            : "import json,sys; print(json.dumps(json.load(sys.stdin)))";
        const result = await runScriptTool(tool({ type, code }), { text }, { cwd });
        expect(result).toMatchObject({ output: { text }, exitCode: 0, error: null });
        await expect(access(marker)).rejects.toMatchObject({ code: "ENOENT" });
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    },
  );

  it("rejects invalid input before executing code", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "paseo-script-validation-"));
    try {
      const definition = tool({
        type: "bash",
        code: "touch executed; printf '{}'",
        inputSchema: {
          type: "object",
          properties: { count: { type: "integer" } },
          required: ["count"],
          additionalProperties: false,
        },
      });
      expect(await runScriptTool(definition, { count: "wrong" }, { cwd })).toMatchObject({
        stdout: "",
        stderr: "",
        exitCode: 2,
        error: expect.stringMatching(/Invalid input/),
      });
      await expect(access(join(cwd, "executed"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("preserves a script's nonzero exit without validating stdout", async () => {
    expect(
      await runScriptTool(
        tool({ type: "bash", code: "printf 'not JSON'; printf 'failure details' >&2; exit 7" }),
        {},
      ),
    ).toEqual({
      stdout: "not JSON",
      stderr: "failure details",
      exitCode: 7,
      error: expect.stringMatching(/code 7/),
    });
  });

  it.each(["", " \n\t ", "not JSON", "{}\n{}", '{"count":"wrong"}'])(
    "rejects invalid stdout or output schema: %j",
    async (stdout) => {
      const result = await runScriptTool(
        tool({
          code: `import sys; sys.stdout.write(${JSON.stringify(stdout)})`,
          outputSchema: {
            type: "object",
            properties: { count: { type: "integer" } },
            required: ["count"],
          },
        }),
        {},
      );
      expect(result).toEqual({
        stdout,
        stderr: "",
        exitCode: 2,
        error: expect.stringMatching(/Invalid output/),
      });
    },
  );

  it.each([
    ["null", null, { type: "null" }],
    ["[1,2]", [1, 2], { type: "array", items: { type: "integer" } }],
    ['"text"', "text", { type: "string" }],
    ["2", 2, { type: "number" }],
    ["false", false, { type: "boolean" }],
  ])(
    "accepts one JSON value with surrounding whitespace: %s",
    async (stdout, output, outputSchema) => {
      const result = await runScriptTool(
        tool({
          type: "bash",
          code: `printf ' \\n%s\\n\\t' '${stdout}'`,
          outputSchema,
        }),
        {},
      );
      expect(result).toEqual({
        output,
        stdout: ` \n${stdout}\n\t`,
        stderr: "",
        exitCode: 0,
        error: null,
      });
    },
  );

  it("returns exit 2 when the working directory prevents interpreter startup", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "paseo-script-start-"));
    await rm(cwd, { recursive: true, force: true });
    expect(await runScriptTool(tool(), {}, { cwd })).toMatchObject({
      stdout: "",
      stderr: "",
      exitCode: 2,
      error: expect.stringMatching(/Unable to start/),
    });
  });

  it("handles stdin EPIPE when the script exits without reading a large input", async () => {
    const result = await runScriptTool(tool({ type: "bash", code: "exit 13" }), {
      text: "a".repeat(100_000),
    });
    expect(result).toMatchObject({
      stdout: "",
      stderr: "",
      exitCode: 13,
      error: expect.stringMatching(/code 13/),
    });
  });

  it.each([true, false])(
    "kills descendants on timeout even when the parent remains running: %s",
    async (parentRunning) => {
      const childCode =
        "import signal,time; signal.signal(signal.SIGTERM,signal.SIG_IGN); time.sleep(3)";
      const code = [
        "import json,subprocess,sys,time",
        `child=subprocess.Popen([sys.executable,"-u","-c",${JSON.stringify(childCode)}])`,
        'print(json.dumps({"pid":child.pid}),flush=True)',
        parentRunning ? "time.sleep(3)" : "",
      ].join("\n");
      const started = Date.now();
      const result = await runScriptTool(tool({ code, timeoutMs: 1000 }), {});
      const child: { pid: number } = JSON.parse(result.stdout);
      try {
        expect(result).toMatchObject({ exitCode: 2, error: expect.stringMatching(/timed out/i) });
        expect(Date.now() - started).toBeLessThan(2500);
        const state = await promisify(execFile)("ps", ["-o", "stat=", "-p", String(child.pid)])
          .then(({ stdout }) => stdout.trim())
          .catch(() => "");
        expect(state === "" || state.startsWith("Z")).toBe(true);
      } finally {
        try {
          process.kill(child.pid, "SIGKILL");
        } catch {
          // Already reaped by the OS.
        }
      }
    },
  );

  it("does not execute a script when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    expect(
      await runScriptTool(
        tool({ type: "bash", code: "printf 'executed' >&2; printf '{}'" }),
        {},
        {
          signal: controller.signal,
        },
      ),
    ).toEqual({
      stdout: "",
      stderr: "",
      exitCode: 2,
      error: expect.stringMatching(/aborted/i),
    });
  });

  it("aborts a running process group and closes descendant-held pipes", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "paseo-script-abort-"));
    const watcher = watch(cwd);
    const controller = new AbortController();
    let watchdog: ReturnType<typeof setTimeout>;
    const ready = new Promise<void>((resolve, reject) => {
      watchdog = setTimeout(() => reject(new Error("Script readiness timed out")), 2500);
      watcher.on("change", (_event, filename) => {
        if (filename === "ready") resolve();
      });
    });
    const code = [
      "import json,subprocess,sys,time",
      'child=subprocess.Popen([sys.executable,"-u","-c","import time; time.sleep(3)"])',
      'print(json.dumps({"pid":child.pid}),flush=True)',
      'open("ready","w").close()',
      "time.sleep(3)",
    ].join("\n");
    const running = runScriptTool(tool({ code }), {}, { cwd, signal: controller.signal });
    try {
      await ready;
      controller.abort();
      const result = await running;
      const child: { pid: number } = JSON.parse(result.stdout);
      try {
        expect(result).toMatchObject({ exitCode: 2, error: expect.stringMatching(/aborted/i) });
        const state = await promisify(execFile)("ps", ["-o", "stat=", "-p", String(child.pid)])
          .then(({ stdout }) => stdout.trim())
          .catch(() => "");
        expect(state === "" || state.startsWith("Z")).toBe(true);
      } finally {
        try {
          process.kill(child.pid, "SIGKILL");
        } catch {
          // Already reaped.
        }
      }
    } finally {
      clearTimeout(watchdog!);
      watcher.close();
      controller.abort();
      await running;
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it.each(["stdout", "stderr", "combined"] as const)(
    "limits total captured output and kills descendants for %s overflow",
    async (channel) => {
      const writes =
        channel === "combined"
          ? 'sys.stdout.write("a"*600000); sys.stdout.flush(); sys.stderr.write("b"*600000); sys.stderr.flush()'
          : `sys.${channel}.write("a"*1100000); sys.${channel}.flush()`;
      const code = [
        "import json,subprocess,sys,time",
        'child=subprocess.Popen([sys.executable,"-u","-c","import time; time.sleep(3)"])',
        'print(json.dumps({"pid":child.pid}),file=sys.stderr,flush=True)',
        writes,
        "time.sleep(3)",
      ].join("\n");
      const result = await runScriptTool(tool({ code }), {});
      const child: { pid: number } = JSON.parse(result.stderr.split("\n")[0]);
      try {
        expect(result).toMatchObject({
          exitCode: 2,
          error: expect.stringMatching(/output.*limit/i),
        });
        const bytes = Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr);
        expect(bytes).toBeLessThanOrEqual(1024 * 1024);
        const state = await promisify(execFile)("ps", ["-o", "stat=", "-p", String(child.pid)])
          .then(({ stdout }) => stdout.trim())
          .catch(() => "");
        expect(state === "" || state.startsWith("Z")).toBe(true);
      } finally {
        try {
          process.kill(child.pid, "SIGKILL");
        } catch {
          // Already reaped.
        }
      }
    },
  );

  it("keeps the byte cap when truncation splits a multibyte UTF-8 character", async () => {
    const result = await runScriptTool(
      tool({
        code: 'import sys,time; sys.stdout.buffer.write(b"\\xe2\\x82\\xac"*400000); sys.stdout.flush(); time.sleep(3)',
      }),
      {},
    );
    expect(result).toMatchObject({ exitCode: 2, error: expect.stringMatching(/output.*limit/i) });
    expect(Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr)).toBeLessThanOrEqual(
      1024 * 1024,
    );
  });

  it("accepts output exactly at the byte limit", async () => {
    const result = await runScriptTool(
      tool({
        code: 'import json,sys; sys.stdout.write(json.dumps("a"*(1048576-2)))',
        outputSchema: { type: "string" },
      }),
      {},
    );
    expect(result).toMatchObject({ exitCode: 0, error: null, output: "a".repeat(1048576 - 2) });
    expect(Buffer.byteLength(result.stdout)).toBe(1048576);
  });

  it.each(["bash", "python"] as const)(
    "reports a missing %s interpreter in an isolated environment",
    async (type) => {
      const cwd = await mkdtemp(join(tmpdir(), "paseo-no-interpreters-"));
      try {
        const url = new URL("./custom-script-tool-runner.ts", import.meta.url).href;
        const code = `import {runScriptTool} from ${JSON.stringify(url)}; console.log(JSON.stringify(await runScriptTool(${JSON.stringify(tool({ type }))},{})))`;
        const { stdout } = await promisify(execFile)(
          process.execPath,
          ["--import", "tsx", "--input-type=module", "-e", code],
          { env: { ...process.env, PATH: cwd }, timeout: 2500 },
        );
        expect(JSON.parse(stdout)).toEqual({
          stdout: "",
          stderr: "",
          exitCode: 2,
          error: expect.stringMatching(/Unable to start.*ENOENT/),
        });
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    },
  );

  it("removes abort listeners when a successful process closes", async () => {
    const controller = new AbortController();
    expect(
      await runScriptTool(
        tool({ type: "bash", code: "printf '{}'" }),
        {},
        {
          signal: controller.signal,
        },
      ),
    ).toMatchObject({ exitCode: 0, error: null });
    expect(getEventListeners(controller.signal, "abort")).toEqual([]);
  });

  it.each([Number.NaN, Infinity, undefined, new Date(0)])(
    "rejects input values that cannot be represented as JSON without changing type: %s",
    async (value) => {
      const result = await runScriptTool(
        tool({ type: "bash", code: "printf 'executed' >&2; printf '{}'" }),
        { extra: value },
      );
      expect(result).toMatchObject({
        stdout: "",
        stderr: "",
        exitCode: 2,
        error: expect.stringMatching(/JSON/),
      });
    },
  );

  it("rejects incomplete UTF-8 rather than silently discarding bytes from successful stdout", async () => {
    expect(
      await runScriptTool(tool({ code: 'import sys; sys.stdout.buffer.write(b"{}\\xe2")' }), {}),
    ).toMatchObject({ exitCode: 2, error: expect.stringMatching(/Invalid output/) });
  });

  it("rejects non-finite parsed output even with an unconstrained output schema", async () => {
    expect(
      await runScriptTool(tool({ type: "bash", code: "printf '1e999'", outputSchema: {} }), {}),
    ).toMatchObject({ exitCode: 2, error: expect.stringMatching(/Invalid output/) });
  });
});

describe("parseScriptToolArgs", () => {
  it("parses typed flags, JSON values, boolean forms and nested defaults", () => {
    const definition = tool({
      inputSchema: {
        type: "object",
        properties: {
          text: { type: "string" },
          count: { type: "integer" },
          ratio: { type: "number" },
          verbose: { type: "boolean" },
          quiet: { type: "boolean" },
          enabled: { type: "boolean" },
          tags: { type: "array", items: { type: "string" } },
          config: {
            type: "object",
            properties: { retries: { type: "integer", default: 3 } },
          },
          mode: { type: "string", enum: ["fast", "slow"], default: "fast" },
        },
        required: ["text", "count"],
      },
    });
    expect(
      parseScriptToolArgs(definition, [
        "--text=hello world=a",
        "--count",
        "-3",
        "--ratio=2.5e1",
        "--verbose",
        "--quiet",
        "false",
        "--no-enabled",
        "--tags",
        '["one","two"]',
        "--config={}",
      ]),
    ).toEqual({
      text: "hello world=a",
      count: -3,
      ratio: 25,
      verbose: true,
      quiet: false,
      enabled: false,
      tags: ["one", "two"],
      config: { retries: 3 },
      mode: "fast",
    });
  });

  it("resolves local references for boolean and string flags", () => {
    expect(
      parseScriptToolArgs(
        tool({
          inputSchema: {
            type: "object",
            properties: {
              verbose: { $ref: "#/$defs/boolean" },
              text: { $ref: "#/$defs/string" },
            },
            $defs: { boolean: { type: "boolean" }, string: { type: "string" } },
          },
        }),
        ["--verbose", "--text=123"],
      ),
    ).toEqual({ verbose: true, text: "123" });
  });

  it("keeps --json and --home as business parameters and preserves strings", () => {
    const definition = tool({
      inputSchema: {
        type: "object",
        properties: {
          json: { type: "string" },
          home: { type: "string" },
          text: { type: "string" },
        },
      },
    });
    expect(
      parseScriptToolArgs(definition, [
        "--json",
        "false",
        "--home",
        "/tmp/a b",
        "--text=$(touch /tmp/should-not-run); 'quotes' &\n$HOME",
      ]),
    ).toEqual({
      json: "false",
      home: "/tmp/a b",
      text: "$(touch /tmp/should-not-run); 'quotes' &\n$HOME",
    });
    expect(parseScriptToolArgs(definition, ["--text="])).toEqual({ text: "" });
  });

  it.each([
    ["--unknown", "value"],
    ["--text=a", "--text", "b"],
    ["--text"],
    ["--text", "--mode=fast"],
    ["positional"],
    ["--"],
    ["--mode=other"],
    ["--text=x", "extra"],
    ["--no-text"],
  ])("rejects invalid arguments %j", (...argv) => {
    expect(() => parseScriptToolArgs(tool(), argv)).toThrow();
  });

  it("rejects missing required properties and applies defaults without mutating the schema", () => {
    const definition = tool({
      inputSchema: {
        type: "object",
        properties: {
          text: { type: "string" },
          config: {
            type: "object",
            default: {},
            properties: { count: { type: "integer", default: 2 } },
          },
        },
        required: ["text"],
      },
    });
    const original = JSON.stringify(definition);
    expect(() => parseScriptToolArgs(definition, [])).toThrow(/required.*text/);
    expect(parseScriptToolArgs(definition, ["--text=a"])).toEqual({
      text: "a",
      config: { count: 2 },
    });
    expect(JSON.stringify(definition)).toBe(original);
  });

  it.each([
    ["--enabled=1"],
    ["--enabled", "yes"],
    ["--enabled", "--no-enabled"],
    ["--no-enabled=false"],
    ["--count=1.5"],
    ["--count=NaN"],
    ["--count=1tail"],
    ["--count=01"],
    ["--count=1e999"],
    ["--tags=not-json"],
    ["--tags={}"],
    ["--config=[]"],
  ])("rejects wrong typed flag values %j", (...argv) => {
    const definition = tool({
      inputSchema: {
        type: "object",
        properties: {
          enabled: { type: "boolean" },
          count: { type: "integer" },
          tags: { type: "array", items: { type: "string" } },
          config: { type: "object" },
        },
      },
    });
    expect(() => parseScriptToolArgs(definition, argv)).toThrow();
  });
});
