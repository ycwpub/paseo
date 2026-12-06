import { spawn } from "node:child_process";
import { Worker } from "node:worker_threads";
import {
  LarkPromptVariablesSchema,
  resolveLarkMessageRuleInput,
  type LarkPromptVariable,
} from "@getpaseo/protocol/messages";
import { LARK_PYTHON_MESSAGE_CONTEXT } from "./lark-python-message-predicate.js";
import { formatLarkUserPrompt, type NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { terminateWithTreeKill } from "../../../utils/tree-kill.js";

export function shouldCollectLarkPromptContext(
  template: string,
  previousMessageCount: number,
  followingMessageCount: number,
): boolean {
  return (
    /\{\{\s*context\s*\}\}/u.test(template) &&
    (previousMessageCount > 0 || followingMessageCount > 0)
  );
}

async function extractRegex(pattern: string, text: string): Promise<string> {
  const source = [
    "const { parentPort, workerData } = require('node:worker_threads');",
    "const match = new RegExp(workerData.pattern, 'u').exec(workerData.text);",
    "parentPort.postMessage(match ? (match.length > 1 ? match[1] ?? null : match[0]) : null);",
  ].join("\n");
  const worker = new Worker(source, { eval: true, workerData: { pattern, text } });
  try {
    return await new Promise<string>((resolve, reject) => {
      let settled = false;
      const finish = (error: Error | null, value?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(value!);
      };
      const timer = setTimeout(() => finish(new Error("正则提取超时")), 2_000);
      worker.once("message", (value: unknown) => {
        if (typeof value === "string") finish(null, value);
        else finish(new Error("正则表达式未提取到字符串"));
      });
      worker.once("error", (error) => finish(error));
      worker.once("exit", () => finish(new Error("正则提取线程已退出")));
    });
  } finally {
    await worker.terminate();
  }
}

export function renderLarkPromptTemplate(
  template: string,
  variables: Record<string, string | undefined>,
): string {
  const missing = new Set<string>();
  const rendered = template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/gu, (_match, name: string) => {
    const value = Object.hasOwn(variables, name) ? variables[name] : undefined;
    if (value === undefined) {
      missing.add(name);
      return "";
    }
    return value;
  });
  if (missing.size)
    throw new Error(`处理提示词包含未知变量或缺少原始数据：${[...missing].join("、")}`);
  return rendered;
}

async function extractPython(script: string, event: NormalizedLarkMessageEvent): Promise<string> {
  const wrapper = [
    "import json, sys, contextlib",
    "value = json.load(sys.stdin)",
    LARK_PYTHON_MESSAGE_CONTEXT,
    "result = None",
    "with contextlib.redirect_stdout(sys.stderr):",
    "    exec(" + JSON.stringify(script) + ")",
    "if not isinstance(result, str):",
    "    raise TypeError('Python 提取必须将字符串赋给 result')",
    "print(json.dumps(result))",
  ].join("\n");
  const child = spawn(process.platform === "win32" ? "python" : "python3", ["-c", wrapper], {
    stdio: "pipe",
    windowsHide: true,
  });
  let stdout: string;
  try {
    stdout = await new Promise<string>((resolve, reject) => {
      let settled = false;
      let outputBytes = 0;
      const chunks: Buffer[] = [];
      const finish = (error: Error | null, value?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        if (error) reject(error);
        else resolve(value!);
      };
      const fail = (error: Error) => finish(error);
      const timer = setTimeout(() => fail(new Error("Python 提取超时")), 2_000);
      const collect = (chunk: Buffer, isStdout: boolean) => {
        outputBytes += chunk.length;
        if (outputBytes > 64 * 1024) {
          fail(new Error("Python 提取输出超过 64 KiB"));
          return;
        }
        if (isStdout) chunks.push(chunk);
      };
      child.stdout.on("data", (chunk: Buffer) => collect(chunk, true));
      child.stderr.on("data", (chunk: Buffer) => collect(chunk, false));
      child.on("error", fail);
      child.stdin.on("error", fail);
      child.on("close", (code) => {
        if (settled) return;
        if (code !== 0) {
          fail(new Error("Python 提取执行失败"));
          return;
        }
        finish(null, Buffer.concat(chunks).toString("utf8"));
      });
      child.stdin.end(
        JSON.stringify(
          JSON.stringify({
            value: event.text,
            message_text: event.text,
            message: event.rawMessage ?? {},
          }),
        ),
      );
    });
  } finally {
    await terminateWithTreeKill(child, {
      gracefulSignal: "SIGKILL",
      forceSignal: "SIGKILL",
      gracefulTimeoutMs: 0,
      forceTimeoutMs: 500,
    });
  }
  const value: unknown = JSON.parse(stdout);
  if (typeof value !== "string") throw new Error("Python 提取必须返回字符串");
  return value;
}

export async function extractLarkPromptVariables(
  variables: readonly LarkPromptVariable[],
  event: NormalizedLarkMessageEvent,
): Promise<Record<string, string>> {
  const validated = LarkPromptVariablesSchema.parse(variables);
  const extracted: [string, string][] = [];
  for (const variable of validated) {
    try {
      if (variable.type === "python") {
        extracted.push([variable.name, await extractPython(variable.script, event)]);
        continue;
      }
      const value = resolveLarkMessageRuleInput({
        input: variable.input,
        text: event.text,
        rawMessage: event.rawMessage,
      });
      if (value === null) throw new Error("取值原字段缺失或不是字符串");
      extracted.push([variable.name, await extractRegex(variable.pattern, value)]);
    } catch (error) {
      throw new Error(
        `提示词变量 ${variable.name} 提取失败：${error instanceof Error ? error.message : "未知错误"}`,
        { cause: error },
      );
    }
  }
  return Object.fromEntries(extracted);
}

export async function buildLarkPromptVariables(input: {
  event: NormalizedLarkMessageEvent;
  supplementalEvents: readonly NormalizedLarkMessageEvent[];
  chatName?: string | null;
  name: string;
  projectVariables: Record<string, string>;
  promptVariables?: readonly LarkPromptVariable[];
}): Promise<Record<string, string | undefined>> {
  const { event } = input;
  return {
    ...input.projectVariables,
    ...(await extractLarkPromptVariables(input.promptVariables ?? [], event)),
    message: event.rawMessage ? JSON.stringify(event.rawMessage) : undefined,
    message_text: event.text,
    message_id: event.messageId,
    message_time:
      event.createTime !== null && Number.isFinite(event.createTime)
        ? new Date(
            event.createTime < 10_000_000_000 ? event.createTime * 1_000 : event.createTime,
          ).toISOString()
        : "",
    chat_id: event.chatId,
    chat_name: input.chatName ?? "",
    sender_open_id: event.openId ?? "",
    sender_name: event.displayName,
    processor_name: input.name,
    mode_name: input.name,
    context: [
      formatLarkUserPrompt(event),
      ...input.supplementalEvents.map(formatLarkUserPrompt),
    ].join("\n\n"),
  };
}
