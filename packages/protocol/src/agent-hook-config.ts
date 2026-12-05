import { z } from "zod";

export const AGENT_HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "PreCompact",
  "PostCompact",
  "SubagentStart",
  "SubagentStop",
  "Stop",
] as const;

export const AgentHookEventSchema = z.enum(AGENT_HOOK_EVENTS);

export const ConfiguredAgentHookSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    event: AgentHookEventSchema,
    enabled: z.boolean().optional(),
    command: z.string().trim().min(1).max(4_096),
    args: z.array(z.string().max(4_096)).max(64).optional(),
    env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/u), z.string()).optional(),
    timeoutMs: z.number().int().min(100).max(120_000).optional(),
    failureMode: z.enum(["continue", "block"]).optional(),
  })
  .passthrough();

export const ConfiguredAgentHooksSchema = z
  .object({
    enabled: z.boolean(),
    hooks: z.array(ConfiguredAgentHookSchema).max(50),
  })
  .passthrough();

export type AgentHookEvent = z.infer<typeof AgentHookEventSchema>;
export type ConfiguredAgentHook = z.infer<typeof ConfiguredAgentHookSchema>;
export type ConfiguredAgentHooks = z.infer<typeof ConfiguredAgentHooksSchema>;

export const BLOCKABLE_AGENT_HOOK_EVENTS = [
  "UserPromptSubmit",
  "PreToolUse",
  "PermissionRequest",
] as const satisfies readonly AgentHookEvent[];
