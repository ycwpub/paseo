import type { AgentHookEvent } from "@getpaseo/protocol/messages";

interface NativeAgentHookContext {
  nativeEvents: readonly AgentHookEvent[];
  commandForEvent(event: AgentHookEvent): string;
  commandWindowsForEvent(event: AgentHookEvent): string;
  timeoutSecForEvent(event: AgentHookEvent): number;
}

export interface NativeCommandHook {
  type: "command";
  command: string;
  commandWindows: string;
  timeout: number;
}

export interface NativeHookMatcher {
  matcher: string;
  hooks: NativeCommandHook[];
}

function hookMatcher(context: NativeAgentHookContext, event: AgentHookEvent): NativeHookMatcher {
  return {
    matcher: "",
    hooks: [
      {
        type: "command",
        command: context.commandForEvent(event),
        commandWindows: context.commandWindowsForEvent(event),
        timeout: context.timeoutSecForEvent(event),
      },
    ],
  };
}

function nativeHookMatcherToToml(matcher: NativeHookMatcher): string {
  const hooks = matcher.hooks
    .map(
      (hook) =>
        `{ type = ${JSON.stringify(hook.type)}, command = ${JSON.stringify(
          hook.command,
        )}, commandWindows = ${JSON.stringify(hook.commandWindows)}, timeout = ${hook.timeout} }`,
    )
    .join(", ");
  return `{ matcher = ${JSON.stringify(matcher.matcher)}, hooks = [${hooks}] }`;
}

export function buildTraeHookOverride(
  event: AgentHookEvent,
  matchers: readonly NativeHookMatcher[],
): string {
  return `hooks.${event}=[${matchers.map(nativeHookMatcherToToml).join(", ")}]`;
}

function objectRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

export function appendConfiguredHooksToNativeConfig(
  input: Record<string, unknown>,
  context: NativeAgentHookContext | null | undefined,
): Record<string, unknown> {
  if (!context) return input;
  const features = objectRecord(input.features);
  const hooks = objectRecord(input.hooks);
  for (const event of context.nativeEvents) {
    const existing = Array.isArray(hooks[event]) ? hooks[event] : [];
    hooks[event] = [...existing, hookMatcher(context, event)];
  }
  return {
    ...input,
    features: { ...features, hooks: true },
    hooks,
  };
}

export function buildTraeConfiguredHookArgs(
  context: NativeAgentHookContext | null | undefined,
  existingByEvent: Partial<Record<AgentHookEvent, NativeHookMatcher[]>> = {},
): string[] {
  if (!context) return [];
  const args = ["--enable", "hooks"];
  for (const event of context.nativeEvents) {
    const matchers = [...(existingByEvent[event] ?? []), hookMatcher(context, event)];
    args.push("-c", buildTraeHookOverride(event, matchers));
  }
  args.push("--dangerously-bypass-hook-trust");
  return args;
}
