import { z } from "zod";

export const ScriptCliToolDefinitionSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_-]*$/),
    name: z.string().trim().min(1).optional(),
    description: z.string().default(""),
    type: z.enum(["bash", "python"]),
    code: z
      .string()
      .min(1)
      .max(1024 * 1024)
      .refine((code) => Boolean(code.trim()), "工具代码不能为空"),
    inputSchema: z.record(z.string(), z.unknown()),
    outputSchema: z.record(z.string(), z.unknown()),
    timeoutMs: z.number().int().min(1000).max(600_000).optional(),
    command: z.never().optional(),
    usage: z.string().optional(),
    requirements: z.array(z.string()).optional(),
  })
  .strict();
export type ScriptCliToolDefinition = z.infer<typeof ScriptCliToolDefinitionSchema>;

const inspectedToolPayload = z.object({
  tool: ScriptCliToolDefinitionSchema.nullable(),
  version: z.string().nullable(),
  error: z.string().nullable(),
});
export const CliToolsInspectRequestSchema = z.object({
  type: z.literal("cli_tools.inspect.request"),
  requestId: z.string(),
  id: z.string(),
});
export const CliToolsInspectResponseSchema = z.object({
  type: z.literal("cli_tools.inspect.response"),
  payload: inspectedToolPayload.extend({ requestId: z.string() }),
});
export const CliToolsSaveRequestSchema = z.object({
  type: z.literal("cli_tools.save.request"),
  requestId: z.string(),
  tool: ScriptCliToolDefinitionSchema,
  expectedVersion: z.string().nullable(),
});
export const CliToolsSaveResponseSchema = z.object({
  type: z.literal("cli_tools.save.response"),
  payload: inspectedToolPayload.extend({ requestId: z.string() }),
});
export const CliToolsDeleteRequestSchema = z.object({
  type: z.literal("cli_tools.delete.request"),
  requestId: z.string(),
  id: z.string(),
  expectedVersion: z.string(),
});
export const CliToolsDeleteResponseSchema = z.object({
  type: z.literal("cli_tools.delete.response"),
  payload: z.object({ requestId: z.string(), id: z.string(), error: z.string().nullable() }),
});
export const ScriptCliToolResultSchema = z.object({
  output: z.unknown().optional(),
  stdout: z.string(),
  stderr: z.string(),
  exitCode: z.number().int(),
  error: z.string().nullable(),
});
export type ScriptCliToolResult = z.infer<typeof ScriptCliToolResultSchema>;
export const CliToolsRunRequestSchema = z.object({
  type: z.literal("cli_tools.run.request"),
  requestId: z.string(),
  id: z.string(),
  input: z.record(z.string(), z.unknown()),
  cwd: z.string().optional(),
});
export const CliToolsRunResponseSchema = z.object({
  type: z.literal("cli_tools.run.response"),
  payload: ScriptCliToolResultSchema.extend({ requestId: z.string() }),
});
