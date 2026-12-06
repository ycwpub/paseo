import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test, vi } from "vitest";
import { normalizeLarkMessageEvent } from "./lark-message-format.js";
import { extractLarkPromptVariables, renderLarkPromptTemplate } from "./lark-prompt-variables.js";

const event = normalizeLarkMessageEvent({
  message: {
    message_id: "om_1",
    chat_id: "oc_1",
    message_type: "text",
    content: '{"text":"订单：ABC-123"}',
  },
  sender: { sender_id: { open_id: "ou_1" }, sender_type: "user" },
})!;

function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("Lark prompt extraction", () => {
  test.each(["message.content", "message_content.text", "message_text"])(
    "extracts regex from %s",
    async (fieldPath) => {
      expect(
        await extractLarkPromptVariables(
          [
            {
              name: "order",
              type: "regex",
              pattern: "ABC-\\d+",
              input: { type: "raw_message", path: fieldPath },
            },
          ],
          event,
        ),
      ).toEqual({ order: "ABC-123" });
    },
  );

  test("extracts API content through message_content.text", async () => {
    expect(
      await extractLarkPromptVariables(
        [
          {
            name: "order",
            type: "regex",
            pattern: "ABC-\\d+",
            input: { type: "raw_message", path: "message_content.text" },
          },
        ],
        { ...event, rawMessage: { body: { content: '{"text":"ABC-123"}' } } },
      ),
    ).toEqual({ order: "ABC-123" });
  });

  test("terminates runaway regex extraction at the two-second boundary", async () => {
    const started = Date.now();
    await expect(
      extractLarkPromptVariables([{ name: "expensive", type: "regex", pattern: "^(a+)+$" }], {
        ...event,
        text: "a".repeat(40) + "!",
      }),
    ).rejects.toThrow("超时");
    expect(Date.now() - started).toBeLessThan(4_000);
  });
  test("does not block other daemon work during expensive regex extraction", async () => {
    let timerRan = false;
    const timer = setTimeout(() => {
      timerRan = true;
    }, 10);
    try {
      await expect(
        extractLarkPromptVariables([{ name: "expensive", type: "regex", pattern: "^(a+)+$" }], {
          ...event,
          text: "a".repeat(24) + "!",
        }),
      ).rejects.toThrow("expensive");
      expect(timerRan).toBe(true);
    } finally {
      clearTimeout(timer);
    }
  });
  test("reaps Python descendants on timeout", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "lark-prompt-child-"));
    const pidFile = path.join(dir, "pid");
    let descendant: number | undefined;
    try {
      await expect(
        extractLarkPromptVariables(
          [
            {
              name: "timeout",
              type: "python",
              script: [
                "import subprocess, sys",
                "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(20)'])",
                `with open(${JSON.stringify(pidFile)}, 'w') as f: f.write(str(child.pid))`,
                "while True: pass",
              ].join("\n"),
            },
          ],
          event,
        ),
      ).rejects.toThrow("超时");
      descendant = Number.parseInt(await readFile(pidFile, "utf8"), 10);
      expect(Number.isSafeInteger(descendant)).toBe(true);
      await vi.waitFor(
        () => {
          expect(isProcessRunning(descendant!)).toBe(false);
        },
        { timeout: 1_000 },
      );
    } finally {
      if (descendant && isProcessRunning(descendant)) {
        process.kill(descendant, "SIGKILL");
      }
      await rm(dir, { recursive: true, force: true });
    }
  });
  test("does not block other daemon work while Python is running", async () => {
    let timerRan = false;
    const timer = setTimeout(() => {
      timerRan = true;
    }, 10);
    try {
      await extractLarkPromptVariables(
        [{ name: "slow", type: "python", script: "import time\ntime.sleep(0.1)\nresult = 'done'" }],
        event,
      );
      expect(timerRan).toBe(true);
    } finally {
      clearTimeout(timer);
    }
  });
  test("extracts the first capture or the full match without recursively rendering inserted text", async () => {
    expect(
      await extractLarkPromptVariables(
        [
          { name: "capture", type: "regex", pattern: "订单：(.*)" },
          { name: "full", type: "regex", pattern: "ABC-\\d+" },
          {
            name: "raw",
            type: "regex",
            pattern: "(om_.*)",
            input: { type: "raw_message", path: "message.message_id" },
          },
        ],
        event,
      ),
    ).toEqual({ capture: "ABC-123", full: "ABC-123", raw: "om_1" });
    expect(renderLarkPromptTemplate("{{capture}}", { capture: "{{unresolved}}" })).toBe(
      "{{unresolved}}",
    );
  });
  test("fails missing fields, non-string fields, non-matches and missing captures without falling back", async () => {
    for (const input of [
      { type: "raw_message" as const, path: "message.missing" },
      { type: "raw_message" as const, path: "message.count" },
    ]) {
      await expect(
        extractLarkPromptVariables([{ name: "field", type: "regex", pattern: "(.*)", input }], {
          ...event,
          rawMessage: { ...event.rawMessage, count: 1 },
        }),
      ).rejects.toThrow("field");
    }
    for (const pattern of ["does-not-exist", "(no)?订单"]) {
      await expect(
        extractLarkPromptVariables([{ name: "field", type: "regex", pattern }], event),
      ).rejects.toThrow("field");
    }
  });
  test("runs Python against original JSON and allows empty string results and diagnostic prints", async () => {
    expect(
      await extractLarkPromptVariables(
        [
          {
            name: "python_value",
            type: "python",
            script:
              "print('diagnostic')\nresult = message_content['text'] + '/' + message['message_id'] + '/' + value",
          },
          { name: "empty", type: "python", script: "result = ''" },
        ],
        event,
      ),
    ).toEqual({ python_value: "订单：ABC-123/om_1/订单：ABC-123", empty: "" });
    expect(
      await extractLarkPromptVariables(
        [{ name: "api", type: "python", script: "result = message_content['text']" }],
        { ...event, rawMessage: { body: { content: '{"text":"API"}' } } },
      ),
    ).toEqual({ api: "API" });
  });
  test.each(["result = True", "raise ValueError('broken')", "print('x' * 70000)\nresult = 'ok'"])(
    "reports Python failure for %s",
    async (script) => {
      await expect(
        extractLarkPromptVariables([{ name: "broken", type: "python", script }], event),
      ).rejects.toThrow("broken");
    },
  );
  test("terminates a Python script at the two-second boundary", async () => {
    const started = Date.now();
    await expect(
      extractLarkPromptVariables(
        [{ name: "timeout", type: "python", script: "while True: pass" }],
        event,
      ),
    ).rejects.toThrow("超时");
    expect(Date.now() - started).toBeLessThan(4_000);
  });
  test("enforces the timeout even when a Python script ignores SIGTERM", async () => {
    const started = Date.now();
    await expect(
      extractLarkPromptVariables(
        [
          {
            name: "timeout",
            type: "python",
            script:
              "import signal, time\nsignal.signal(signal.SIGTERM, signal.SIG_IGN)\nuntil = time.time() + 5\nwhile time.time() < until: pass\nresult = 'late'",
          },
        ],
        event,
      ),
    ).rejects.toThrow("超时");
    expect(Date.now() - started).toBeLessThan(4_000);
  });
});
