import { z } from "zod";
import { USAGE_CLI_TOOL } from "./usage-cli-tool.js";
import { ScriptCliToolDefinitionSchema } from "./custom-script-tools.js";

export const CliToolDescriptorSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  source: z.enum(["builtin", "custom"]),
  command: z.string(),
  usage: z.string(),
  requirements: z.array(z.string()),
  type: z.enum(["bash", "python"]).optional(),
});
export type CliToolDescriptor = z.infer<typeof CliToolDescriptorSchema>;

export const BUILTIN_CLI_TOOLS = [
  {
    id: "pull-master",
    name: "pull-master",
    description: "递归查找 Git 仓库，切换到 master 并仅快进拉取",
    source: "builtin",
    command: "paseo tool pull-master",
    usage: "paseo tool pull-master <directory> [--remote <name>] [--json]",
    requirements: ["Python 3", "Git"],
    arguments: [{ flags: "<directory>", description: "当前主机上的扫描目录" }],
    options: [
      { flags: "--remote <name>", description: "Git remote 名称", defaultValue: "origin" },
      { flags: "--json", description: "输出 JSON 结果" },
    ],
  },
  USAGE_CLI_TOOL,
] as const;

const reservedIds = new Set<string>([
  "ls",
  "list",
  "help",
  ...BUILTIN_CLI_TOOLS.map((tool) => tool.id),
]);
const LegacyCliToolDefinitionSchema = z
  .object({
    id: z
      .string()
      .regex(/^[a-z][a-z0-9-]*$/)
      .refine((id) => !reservedIds.has(id), "工具 ID 已被保留"),
    name: z.string().trim().min(1).optional(),
    description: z.string().default(""),
    command: z
      .array(z.string().refine((argument) => !argument.includes("\u0000"), "参数不能包含空字符"))
      .min(1)
      .refine((argv) => Boolean(argv[0]?.trim()), "执行程序不能为空"),
    usage: z.string().optional(),
    requirements: z.array(z.string()).default([]),
    type: z.never().optional(),
  })
  .strict();
const CustomCliToolDefinitionSchema = z.union([
  LegacyCliToolDefinitionSchema,
  ScriptCliToolDefinitionSchema.refine((tool) => !reservedIds.has(tool.id), "工具 ID 已被保留"),
]);
export type CustomCliToolDefinition = z.infer<typeof CustomCliToolDefinitionSchema>;

export const CustomCliToolsConfigSchema = z
  .object({
    tools: z
      .array(CustomCliToolDefinitionSchema)
      .refine(
        (tools) => new Set(tools.map((tool) => tool.id)).size === tools.length,
        "工具 ID 不能重复",
      ),
  })
  .strict();

export function buildCliToolCatalog(customTools: CustomCliToolDefinition[]): CliToolDescriptor[] {
  return [
    ...BUILTIN_CLI_TOOLS.map((tool) => ({
      id: tool.id,
      name: tool.name,
      description: tool.description,
      source: tool.source,
      command: tool.command,
      usage: tool.usage,
      requirements: [...tool.requirements],
    })),
    ...customTools.map(
      (tool): CliToolDescriptor => ({
        id: tool.id,
        name: tool.name ?? tool.id,
        description: tool.description,
        source: "custom",
        command: `paseo tool ${tool.id}`,
        usage:
          tool.usage ??
          (tool.type
            ? `paseo tool ${tool.id}${Object.keys(tool.inputSchema.properties ?? {})
                .map((key) => ` --${key} <value>`)
                .join("")}`
            : `paseo tool ${tool.id} -- <args...>`),
        requirements: tool.requirements ?? [tool.type === "python" ? "Python 3" : "Bash"],
        ...(tool.type ? { type: tool.type } : {}),
      }),
    ),
  ];
}

export const CliToolsListRequestSchema = z.object({
  type: z.literal("cli_tools.list.request"),
  requestId: z.string(),
});
export const CliToolsListResponseSchema = z.object({
  type: z.literal("cli_tools.list.response"),
  payload: z.object({
    requestId: z.string(),
    tools: z.array(CliToolDescriptorSchema),
    configPath: z.string(),
    configError: z.string().nullable(),
    error: z.string().nullable(),
  }),
});
