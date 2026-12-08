import { z } from "zod";

/**
 * B16 读写身份分离 —— 命令分类。
 *
 * 版本化的已审计命令+参数规则把命令分为 read/write/unknown，deny 规则优先；
 * unknown 且呈写入特征（write-like）的按 write 处理，绝不当 read 放行。shell 间接
 * 调用（`sh -c "..."`）会解析内层命令再分类，不能靠重命名可执行或 shell 包装绕过。
 * 分类结果由 broker 映射为 machine/actor/deny 执行决策。
 */

export type CommandClass = "read" | "write" | "unknown" | "deny";

export interface CommandRule {
  /** Executable basename（精确匹配）。 */
  executable: string;
  /** 可选参数前缀（精确匹配，用于消歧，如 `git log` vs `git commit`）。 */
  args?: readonly string[];
  classification: "read" | "write" | "unknown";
}

export interface CommandPolicy {
  version: number;
  /** deny 规则，优先于一切 read/write 规则。 */
  deny: CommandRule[];
  /** read/write 分类规则。 */
  rules: CommandRule[];
}

export const CommandRuleSchema = z.object({
  executable: z.string().min(1),
  args: z.array(z.string()).optional(),
  classification: z.enum(["read", "write", "unknown"]),
});

export const CommandPolicySchema = z.object({
  version: z.number().int().positive(),
  deny: z.array(CommandRuleSchema),
  rules: z.array(CommandRuleSchema),
});

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "fish", "ksh"]);

/** Write-like argv basenames, used to escalate an unknown command to write (never to read). */
const WRITE_LIKE_ARGV = new Set([
  "rm",
  "mv",
  "cp",
  "mkdir",
  "touch",
  "chmod",
  "chown",
  "truncate",
  "install",
  "npm",
  "pip",
  "cargo",
  "git",
]);

function basename(executable: string): string {
  const normalized = executable.trim();
  const parts = normalized.split("/");
  return parts[parts.length - 1] ?? normalized;
}

function matchesRule(executableBase: string, args: readonly string[], rule: CommandRule): boolean {
  if (executableBase !== rule.executable) return false;
  if (!rule.args || rule.args.length === 0) return true;
  if (args.length < rule.args.length) return false;
  return rule.args.every((expected, index) => args[index] === expected);
}

function matchesAny(
  executableBase: string,
  args: readonly string[],
  rules: readonly CommandRule[],
): boolean {
  return rules.some((rule) => matchesRule(executableBase, args, rule));
}

export interface ShellIndirection {
  /** 内层命令的可执行名（可能是路径）。 */
  executable: string;
  /** 内层命令的剩余参数。 */
  args: string[];
}

/** 按 shell 分词规则切分 `-c` 后的命令串，识别单/双引号与连续空白。 */
function splitCommandString(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (/\s/u.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

/**
 * 解析 `shell -c "<cmd>"` 的内层命令（可执行名 + 完整参数）。返回 null 表示不是 shell
 * 间接调用或内层命令为空。内层参数完整保留，供 deny/rules 的 args 前缀精确匹配。
 */
export function resolveShellIndirection(
  executableBase: string,
  args: readonly string[],
): ShellIndirection | null {
  if (!SHELLS.has(executableBase)) return null;
  const cIndex = args.indexOf("-c");
  if (cIndex < 0 || cIndex + 1 >= args.length) return null;
  const commandString = args[cIndex + 1]?.trim();
  if (!commandString) return null;
  const tokens = splitCommandString(commandString);
  const [executable, ...innerArgs] = tokens;
  if (!executable) return null;
  return { executable, args: innerArgs };
}

function classifyInnerCommand(
  executableToken: string,
  args: readonly string[],
  policy: CommandPolicy,
): CommandClass {
  const innerBase = basename(executableToken);
  if (matchesAny(innerBase, args, policy.deny)) return "deny";
  const innerRule = policy.rules.find((rule) => matchesRule(innerBase, args, rule));
  if (innerRule) return innerRule.classification;
  if (WRITE_LIKE_ARGV.has(innerBase)) return "write";
  return "unknown";
}

export function classifyCommand(input: {
  executable: string;
  args: readonly string[];
  policy: CommandPolicy;
}): CommandClass {
  const policy = CommandPolicySchema.parse(input.policy);
  const executableBase = basename(input.executable);
  const args = [...input.args];

  if (matchesAny(executableBase, args, policy.deny)) return "deny";

  const inner = resolveShellIndirection(executableBase, args);
  if (inner) return classifyInnerCommand(inner.executable, inner.args, policy);

  const rule = policy.rules.find((candidate) => matchesRule(executableBase, args, candidate));
  if (rule) return rule.classification;

  if (WRITE_LIKE_ARGV.has(executableBase)) return "write";
  return "unknown";
}
