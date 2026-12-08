import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { renderLarkBashTemplate, runLarkGroupProcessorBash } from "./lark-group-processor-bash.js";

describe("group processor Bash", () => {
  test("preserves message data without shell or template expansion", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "lark-bash-"));
    try {
      const message = `quote'"\n$(touch injected) \`touch injected\` \\ $HOME {{other}}`;
      const script = renderLarkBashTemplate("message={{message}}\nprintf '%s' \"$message\"", {
        message,
        other: "second expansion",
      });
      expect(await runLarkGroupProcessorBash({ script, cwd })).toEqual({
        stdout: message,
        stderr: "",
        exitCode: 0,
        error: null,
      });
      await expect(readFile(path.join(cwd, "injected"))).rejects.toThrow();
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test.each([
    "value='{{message}}'",
    'value="{{message}}"',
    "cat <<EOF\n{{message}}\nEOF",
    "value=`printf %s {{message}}`",
    "value=$(({{message}}))",
    "printf %s prefix{{message}}",
    "{{message}}",
    "printf %s $'x\\' {{message}} '",
    'value="$(printf \'%s\' " \n{{message}}\n ")"',
    "declare -i value={{message}}",
    "declare -i value\nvalue={{message}}",
    'flags="-i"\ndeclare "$flags" value\nvalue={{message}}',
    "typeset -i value={{message}}",
    "local -i value={{message}}",
    "let {{message}}",
  ])("rejects unsafe placeholder context: %s", (script) => {
    expect(() => renderLarkBashTemplate(script, { message: "data" })).toThrow();
  });

  test("rejects missing variables and NUL data", () => {
    expect(() => renderLarkBashTemplate("value={{missing}}", {})).toThrow("missing");
    expect(() => renderLarkBashTemplate("value={{message}}", { message: "\0" })).toThrow();
  });

  test("rejects implicit arithmetic evaluation before spawning Bash", () => {
    expect(() =>
      renderLarkBashTemplate("declare -i value={{message_text}}", {
        message_text: "a[$(printf INJECTED >&2)0]",
      }),
    ).toThrow();
  });

  test("drains large trailing output before completing", async () => {
    const result = await runLarkGroupProcessorBash({
      script: "head -c 524288 /dev/zero | tr '\\000' x",
      cwd: os.tmpdir(),
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.length).toBe(524288);
  });

  test("reaps background children even after a successful Bash launcher exits", async () => {
    const result = await runLarkGroupProcessorBash({
      script: 'sleep 10 & printf "%s" "$!"',
      cwd: os.tmpdir(),
    });
    expect(result.error).toBeNull();
    expect(result.exitCode).toBe(0);
    const pid = Number(result.stdout);
    expect(pid).toBeGreaterThan(1);
    await expect
      .poll(() => {
        try {
          process.kill(pid, 0);
          return true;
        } catch (error) {
          return (error as NodeJS.ErrnoException).code !== "ESRCH";
        }
      })
      .toBe(false);
  });

  test.each([
    ["true", 0, "", ""],
    ["false; true", 0, "", ""],
    ["printf out; printf err >&2; exit 7", 7, "out", "err"],
    ["set -e; false; printf unreachable", 1, "", ""],
  ])("uses Bash final exit code: %s", async (script, exitCode, stdout, stderr) => {
    const result = await runLarkGroupProcessorBash({ script, cwd: os.tmpdir() });
    expect(result).toMatchObject({ exitCode, stdout, stderr });
    expect(Boolean(result.error)).toBe(exitCode !== 0);
  });

  test("times out and bounds output", async () => {
    const timeout = await runLarkGroupProcessorBash({
      script: "printf before; sleep 10",
      cwd: os.tmpdir(),
      timeoutMs: 100,
    });
    expect(timeout.stdout).toBe("before");
    expect(timeout.error).toContain("超时");
    const output = await runLarkGroupProcessorBash({
      script: "while true; do printf 1234567890; done",
      cwd: os.tmpdir(),
      maxOutputBytes: 100,
    });
    expect(Buffer.byteLength(output.stdout)).toBeLessThanOrEqual(100);
    expect(output.error).toContain("输出");
  });

  test("cancels a process tree and rejects an already cancelled start", async () => {
    const controller = new AbortController();
    const result = runLarkGroupProcessorBash({
      script: "sleep 10 & wait",
      cwd: os.tmpdir(),
      signal: controller.signal,
    });
    controller.abort();
    expect((await result).error).toContain("取消");
    expect(
      (
        await runLarkGroupProcessorBash({
          script: "touch should-not-start",
          cwd: os.tmpdir(),
          signal: controller.signal,
        })
      ).error,
    ).toContain("取消");
  });
});
