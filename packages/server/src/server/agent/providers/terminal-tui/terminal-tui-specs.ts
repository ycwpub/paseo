/**
 * terminal-tui 通用适配器的纯数据规格表。
 *
 * 定义 10 个「无 SDK/ACP/RPC 的终端 TUI CLI」的启动参数派生规则：
 * resume/model/tools(旁路)/cancel/ready。二进制可执行名、resume/model/tools/cancel
 * 语义以 `docs/superpowers/specs/2026-12-02-botmux-registry-coverage.json` 为准，
 * 本表的 ID/executable/resume/model/tools/cancel 列是派生摘要。
 */

/** cancelKey 允许的两个中断按键：Ctrl-C（\x03）或 ESC（\x1b）。 */
export type TerminalTuiCancelKey = "\x03" | "\x1b";

/** buildArgs 的输入：可选 resume 会话句柄与可选模型。 */
export interface TerminalTuiBuildArgsInput {
  resumeId?: string;
  model?: string;
}

/**
 * 单个 terminal-tui provider 的规格。
 *
 * - `buildArgs`：派生完整启动参数序列（tools 旁路/子命令 → resume → model）。
 * - `resume` / `resumeArg`：是否支持经 CLI 续接，以及如何把原生会话 id 拼入参数。
 * - `modelFlag`：用户显式配置 model 时透传的 flag（如 `--model`）。
 * - `cancelKey`：interrupt 注入的中断按键。
 * - `readyPattern`：注入前等待的 ready 输出正则（超时仍注入并 warn）。
 * - `initialPromptFlag`：首条 prompt 经该 flag 注入 spawn args（如 mtr 的 `--prompt`），
 *   此时不注入任何工具旁路 flag。
 * - `toolsArgs`：无条件注入的工具审批旁路 flag 或子命令形态，位于参数最前。
 */
export interface TerminalTuiProviderSpec {
  id: string;
  executable: string;
  buildArgs(input?: TerminalTuiBuildArgsInput): string[];
  resume?: boolean;
  resumeArg?(id: string): string[];
  modelFlag?: string;
  cancelKey: TerminalTuiCancelKey;
  readyPattern?: RegExp;
  initialPromptFlag?: string;
  toolsArgs?: string[];
}

/** 去掉 buildArgs 的规格定义（buildArgs 由 defineSpec 统一派生）。 */
type TerminalTuiSpecDefinition = Omit<TerminalTuiProviderSpec, "buildArgs">;

/**
 * 统一派生 buildArgs：toolsArgs（旁路/子命令）→ resumeArg（若给定 resumeId）→
 * modelFlag + model（若给定 model）。顺序固定，便于单测逐 ID 断言参数序列。
 */
function defineSpec(spec: TerminalTuiSpecDefinition): TerminalTuiProviderSpec {
  return {
    ...spec,
    buildArgs(input: TerminalTuiBuildArgsInput = {}) {
      const args: string[] = [...(spec.toolsArgs ?? [])];
      if (input.resumeId && spec.resumeArg) {
        args.push(...spec.resumeArg(input.resumeId));
      }
      if (input.model && spec.modelFlag) {
        args.push(spec.modelFlag, input.model);
      }
      return args;
    },
  };
}

/** 10 个 terminal-tui ID 的规格表，与 SPEC 表逐 ID 对应。 */
export const TERMINAL_TUI_PROVIDER_SPECS: readonly TerminalTuiProviderSpec[] = [
  defineSpec({
    id: "opencode2",
    executable: "opencode2",
    resume: true,
    resumeArg: (id) => ["-s", id],
    cancelKey: "\x03",
    toolsArgs: ["--auto"],
  }),
  defineSpec({
    id: "mimocode",
    executable: "mimo",
    resume: true,
    resumeArg: (id) => ["--session", id],
    modelFlag: "--model",
    cancelKey: "\x03",
    toolsArgs: ["--trust"],
  }),
  defineSpec({
    id: "mtr",
    executable: "mtr",
    resume: true,
    resumeArg: (id) => ["--session", id],
    cancelKey: "\x03",
    // 无旁路 flag：首条 prompt 经 --prompt 注入 spawn args。
    initialPromptFlag: "--prompt",
  }),
  defineSpec({
    id: "antigravity",
    executable: "agy",
    resume: true,
    resumeArg: (id) => ["--resume", id],
    modelFlag: "--model",
    cancelKey: "\x03",
    toolsArgs: ["--dangerously-skip-permissions"],
  }),
  defineSpec({
    id: "dsh-tui",
    executable: "dsh-tui",
    resume: true,
    resumeArg: (id) => ["--resume", id],
    cancelKey: "\x03",
    // Ink TUI，无旁路 flag，无 ready 正则。
  }),
  defineSpec({
    id: "ebsd",
    executable: "ebsd",
    resume: true,
    resumeArg: (id) => ["--resume", id],
    cancelKey: "\x03",
    // 子命令形态 botmux --session-id --auth-mode service，位于 buildArgs 首元素。
    toolsArgs: ["botmux", "--session-id", "--auth-mode", "service"],
  }),
  defineSpec({
    id: "reasonix",
    executable: "reasonix",
    resume: true,
    resumeArg: (id) => ["--resume", id],
    modelFlag: "--model",
    cancelKey: "\x1b",
    toolsArgs: ["--yolo"],
  }),
  defineSpec({
    id: "codem",
    executable: "codem",
    resume: true,
    resumeArg: (id) => ["--resume", id],
    modelFlag: "--model",
    cancelKey: "\x03",
    readyPattern: /Type a task or use \/ @ ! for commands/,
    toolsArgs: ["--yolo"],
  }),
  defineSpec({
    id: "zcode",
    executable: "zcode",
    resume: true,
    resumeArg: (id) => ["--resume", id],
    modelFlag: "--model",
    cancelKey: "\x1b",
    toolsArgs: ["--mode", "yolo"],
  }),
  defineSpec({
    id: "nca",
    executable: "nca",
    resume: true,
    resumeArg: (id) => ["--resume", id],
    modelFlag: "--model",
    cancelKey: "\x03",
    readyPattern: /Ask\s*NCA\s*to\s*do\s*anything/,
  }),
];

/** 10 个 terminal-tui ID 的集合，供 provider-registry 分支判断与默认不注册口径使用。 */
export const TERMINAL_TUI_PROVIDER_IDS: ReadonlySet<string> = new Set(
  TERMINAL_TUI_PROVIDER_SPECS.map((spec) => spec.id),
);

/** 按 provider id 查规格；未命中返回 undefined。 */
export function getTerminalTuiProviderSpec(id: string): TerminalTuiProviderSpec | undefined {
  return TERMINAL_TUI_PROVIDER_SPECS.find((spec) => spec.id === id);
}
