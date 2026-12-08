import { spawn } from "node:child_process";
import { buildBashScheduleEnvironment } from "../../schedule/bash-process-env.js";
import { terminateWithTreeKill } from "../../../utils/tree-kill.js";

export interface LarkBashResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  error: string | null;
}

/**
 * Substitute once, as complete string values. This intentionally supports a
 * smaller grammar than Bash: interpolation in quotes, heredocs, backticks and
 * arithmetic is rejected because single quoting cannot protect those contexts.
 */
export function renderLarkBashTemplate(
  template: string,
  variables: Record<string, string | undefined>,
): string {
  if (!template.trim()) throw new Error("Bash 脚本不能为空");
  if (template.includes("\0")) throw new Error("Bash 脚本不能包含 NUL");
  if (template.includes("{{") && /<<|`|\$['"]|\$\(\(|(?:^|[\s;])\(\(/u.test(template)) {
    throw new Error(
      "Bash 模板不支持 here-document、特殊引号、反引号或算术上下文；请先将变量赋给普通字符串",
    );
  }
  if (template.includes("{{") && /\b(?:declare|typeset|local|readonly|let)\b/u.test(template)) {
    // Attributes can be set earlier or through dynamic flags. Quoting cannot
    // prevent declare -i / array index arithmetic from evaluating message data.
    throw new Error(
      "Bash 模板不支持 declare、typeset、local、readonly 或 let；请用 name={{变量名}} 的普通字符串赋值",
    );
  }
  return new BashTemplateRenderer(template, variables).render();
}

type BashQuote = "'" | '"' | null;

class BashTemplateRenderer {
  private quote: BashQuote = null;
  private readonly parentheses: BashQuote[] = [];
  private comment = false;

  constructor(
    private readonly template: string,
    private readonly variables: Record<string, string | undefined>,
  ) {}

  render(): string {
    let rendered = "";
    for (let index = 0; index < this.template.length; index++) {
      if (this.template.startsWith("{{", index)) {
        const replacement = this.readVariable(index);
        rendered += replacement.value;
        index += replacement.length - 1;
      } else {
        const token = this.readCharacter(index);
        rendered += token;
        index += token.length - 1;
      }
    }
    return rendered;
  }

  private readVariable(index: number): { value: string; length: number } {
    const { template, variables } = this;
    const match = /^\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/u.exec(template.slice(index));
    if (!match) throw new Error("Bash 模板变量格式错误");
    const prefix = template.slice(0, index);
    const word = /[^\s;|&()<>]*$/u.exec(prefix)?.[0] ?? "";
    const assignment = /^[a-zA-Z_][a-zA-Z0-9_]*=$/u.test(word);
    const statement =
      prefix
        .split(/[;\n|&()]/u)
        .at(-1)
        ?.trim() ?? "";
    const following = template[index + match[0].length];
    if (
      this.quote ||
      this.comment ||
      (word !== "" && !assignment) ||
      (!assignment && (!statement || /^(?:then|do|else)$/u.test(statement))) ||
      (following !== undefined && !/[\s;|&()<>]/u.test(following))
    ) {
      throw new Error(`Bash 变量 ${match[1]} 必须作为独立字符串值使用，不要添加引号或用作命令名`);
    }
    const name = match[1]!;
    const value = Object.hasOwn(variables, name) ? variables[name] : undefined;
    if (value === undefined) throw new Error(`Bash 脚本包含未知变量或缺少原始数据：${name}`);
    if (value.includes("\0")) throw new Error(`Bash 变量 ${name} 不能包含 NUL`);
    return { value: `'${value.replaceAll("'", "'\"'\"'")}'`, length: match[0].length };
  }

  private readParenthesis(index: number): string | null {
    const { template } = this;
    const char = template[index]!;
    if (char === "$" && template[index + 1] === "(" && this.quote !== "'") {
      // Command substitutions have their own quoting scope, including inside
      // double quoted strings. Restore the outer scope at the closing paren.
      this.parentheses.push(this.quote);
      this.quote = null;
      return "$(";
    }
    if (this.quote) return null;
    if (char === "(") {
      this.parentheses.push(null);
      return char;
    }
    if (char === ")") {
      this.quote = this.parentheses.pop() ?? null;
      return char;
    }
    return null;
  }

  private readCharacter(index: number): string {
    const { template } = this;
    const char = template[index]!;
    if (char === "\n") this.comment = false;
    if (this.comment) return char;
    const parenthesis = this.readParenthesis(index);
    if (parenthesis) return parenthesis;
    if (char === "\\" && this.quote !== "'") {
      // Escaped template delimiters are ambiguous; reject instead of partially substituting.
      if (template.startsWith("{{", index + 1)) throw new Error("Bash 模板变量不能使用反斜杠转义");
      return char + (template[index + 1] ?? "");
    } else if (this.quote) {
      if (char === this.quote) this.quote = null;
    } else if (char === "'" || char === '"') {
      this.quote = char;
    } else if (char === "#" && (index === 0 || /[\s;|&()]/u.test(template[index - 1]!))) {
      this.comment = true;
    }
    return char;
  }
}

export async function runLarkGroupProcessorBash(input: {
  script: string;
  cwd: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxOutputBytes?: number;
}): Promise<LarkBashResult> {
  if (input.signal?.aborted) {
    return { stdout: "", stderr: "", exitCode: null, error: "Bash 处理已取消" };
  }
  const child = spawn("bash", ["--noprofile", "--norc", "-s"], {
    cwd: input.cwd,
    env: buildBashScheduleEnvironment(process.env),
    stdio: "pipe",
    detached: process.platform !== "win32",
    windowsHide: true,
  });
  const outputs = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
  const bytes = { stdout: 0, stderr: 0 };
  const maxBytes = input.maxOutputBytes ?? 1024 * 1024;
  let error: string | null = null;
  let termination: Promise<unknown> | undefined;
  const cleanup = () =>
    (termination ??= (async () => {
      // First reap the direct child. macOS existence probes can return EPERM
      // for a zombie group leader before Node has emitted its exit event.
      await terminateWithTreeKill(child, { gracefulTimeoutMs: 200, forceTimeoutMs: 1_000 });
      return await terminateWithTreeKill(child, {
        ownsProcessGroup: process.platform !== "win32",
        gracefulTimeoutMs: 200,
        forceTimeoutMs: 1_000,
      });
    })());
  let timer: NodeJS.Timeout | undefined;
  let abort: (() => void) | undefined;
  try {
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        return resolve();
      };
      const fail = (reason: string) => {
        error ??= reason;
        finish();
      };
      for (const stream of ["stdout", "stderr"] as const) {
        child[stream].on("data", (chunk: Buffer) => {
          const remaining = Math.max(0, maxBytes - bytes[stream]);
          if (remaining) outputs[stream].push(chunk.subarray(0, remaining));
          bytes[stream] += chunk.length;
          if (bytes[stream] > maxBytes) fail(`Bash ${stream} 输出超过 ${maxBytes} 字节`);
        });
      }
      child.once("error", (cause) => fail(`Bash 执行失败：${cause.message}`));
      child.stdin.on("error", (cause) => {
        if ((cause as NodeJS.ErrnoException).code !== "EPIPE") fail(cause.message);
      });
      child.once("close", finish);
      // A background descendant may retain pipes after Bash exits. Reap the
      // owned group at exit rather than waiting indefinitely for stream close.
      child.once("exit", () => {
        void cleanup().then(
          (result) => {
            if (result === "kill-timeout") fail("Bash 进程树回收超时");
            return undefined;
          },
          (cause: unknown) => fail(String(cause)),
        );
      });
      abort = () => fail("Bash 处理已取消");
      input.signal?.addEventListener("abort", abort, { once: true });
      if (input.signal?.aborted) abort();
      timer = setTimeout(() => fail("Bash 处理超时"), input.timeoutMs ?? 60_000);
      child.stdin.end(input.script);
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (abort) input.signal?.removeEventListener("abort", abort);
    await cleanup();
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
  }
  if (!error && child.exitCode !== 0) error = `Bash 执行失败（退出码 ${child.exitCode ?? "无"}）`;
  return {
    stdout: Buffer.concat(outputs.stdout).toString("utf8"),
    stderr: Buffer.concat(outputs.stderr).toString("utf8"),
    exitCode: child.exitCode,
    error,
  };
}
