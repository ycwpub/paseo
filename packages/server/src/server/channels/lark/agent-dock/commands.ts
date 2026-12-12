export type FastCommand =
  | { kind: "toggle" | "status" | "help" }
  | { kind: "set"; enabled: boolean; prompt?: string };
export function parseFastCommand(text: string): FastCommand | null {
  const match = /^\/fast(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  const rest = (match[1] ?? "").trim();
  if (!rest) return { kind: "toggle" };
  const [token, ...words] = rest.split(/\s+/);
  const value = token!.toLowerCase();
  if (["status", "check", "info", "?", "状态"].includes(value) && words.length === 0)
    return { kind: "status" };
  const enabled = ["on", "enable", "enabled", "true", "1", "开", "开启"].includes(value);
  if (!enabled && !["off", "disable", "disabled", "false", "0", "关", "关闭"].includes(value))
    return { kind: "help" };
  const prompt = rest.slice(token!.length).trim();
  return { kind: "set", enabled, ...(prompt ? { prompt } : {}) };
}
export interface LarkFastControls {
  read(
    agentId: string,
  ): Promise<{ provider: string; value: string | null; choices: readonly string[] }>;
  set(agentId: string, value: string, expectedProvider: string): Promise<void>;
}
export async function executeFastCommand(
  host: LarkFastControls,
  agentId: string,
  command: FastCommand,
): Promise<{ ok: boolean; text: string; enabled?: boolean; prompt?: string }> {
  if (command.kind === "help")
    return { ok: false, text: "Usage: /fast [on|off|status]; /fast on <task>" };
  try {
    const control = await host.read(agentId);
    const fast = ["priority", "fast"].find((value) => control.choices.includes(value));
    const normal = control.choices.includes("default") ? "default" : undefined;
    if (!fast || !normal)
      return { ok: false, text: "This session does not advertise a fast service_tier control." };
    const current =
      control.value === fast || control.value === "priority" || control.value === "fast";
    if (command.kind === "status")
      return { ok: true, enabled: current, text: `Fast mode: ${current ? "on" : "off"}` };
    const enabled = command.kind === "set" ? command.enabled : !current;
    await host.set(agentId, enabled ? fast : normal, control.provider);
    return {
      ok: true,
      enabled,
      text: `Fast mode: ${enabled ? "on" : "off"}`,
      ...(command.kind === "set" && command.prompt ? { prompt: command.prompt } : {}),
    };
  } catch {
    // Provider errors can include launch environment credentials.
    return { ok: false, text: "Fast mode could not be changed; no follow-up task was dispatched." };
  }
}

export function groupSessionScope(
  event: {
    chatId: string;
    threadId?: string | null;
    rootMessageId?: string | null;
    userOpenId: string | null;
  },
  scope: "user" | "chat",
): { key: string; threadId: string | null } {
  if (event.threadId) return { key: `topic:${event.threadId}`, threadId: event.threadId };
  if (event.rootMessageId) return { key: `root:${event.rootMessageId}`, threadId: null };
  if (scope === "chat") return { key: "chat", threadId: null };
  if (!event.userOpenId?.trim()) throw new Error("Lark group session identity unresolved");
  return { key: `user:${event.userOpenId}`, threadId: null };
}

export interface SideSettings {
  enabled: boolean;
  prefix: string;
  targetMode?: "follow_current" | "custom_provider";
  provider?: string;
  model?: string;
  thinkingOptionId?: string;
}
export function matchSideChat(text: string, settings: SideSettings): string | null {
  if (!settings.enabled) return null;
  const prefix = settings.prefix.trim();
  if (!prefix || prefix.length > 32) throw new Error("Invalid Lark side conversation prefix");
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = /[A-Za-z0-9_]$/.test(prefix)
    ? `^${escaped}(?:\\s+([\\s\\S]*))?$`
    : `^${escaped}\\s*([\\s\\S]*)$`;
  const found = new RegExp(pattern, "i").exec(text.trim());
  return found ? (found[1] ?? "").trim() : null;
}
export interface SideBinding {
  botId: string;
  appId: string;
  chatId: string;
  rootMessageId: string;
  scopeKey: string;
  operatorOpenId: string;
}
export interface SideAgentDefaults {
  agentId?: string;
  provider: string;
  model?: string;
  cwd?: string;
  modeId?: string;
  thinkingOptionId?: string;
}
export interface LarkSideConversationHost {
  authorize(binding: SideBinding): Promise<boolean>;
  lookup(binding: SideBinding): Promise<{ agentId: string } | null>;
  save(binding: SideBinding, agentId: string): Promise<void>;
  parent(binding: SideBinding): Promise<SideAgentDefaults | null>;
  create(
    input: SideAgentDefaults & {
      parentAgentId?: string;
      binding: SideBinding;
      independent: true;
      systemPrompt: string;
    },
  ): Promise<{ agentId: string }>;
}
/** Host stores side-thread mappings alongside existing authorized channel bindings. */
export class LarkSideConversations {
  private readonly inFlight = new Map<string, Promise<{ agentId: string }>>();
  constructor(private readonly host: LarkSideConversationHost) {}
  resolve(
    binding: SideBinding,
    settings: SideSettings,
    defaults: SideAgentDefaults,
  ): Promise<{ agentId: string }> {
    const key = JSON.stringify([
      binding.botId,
      binding.appId,
      binding.chatId,
      binding.rootMessageId,
      binding.scopeKey,
      binding.operatorOpenId,
    ]);
    const existing = this.inFlight.get(key);
    if (existing)
      return existing.then(async (result) => {
        if (!(await this.host.authorize(binding)))
          throw new Error("Side conversation unauthorized");
        return result;
      });
    const task = this.resolveInternal(binding, settings, defaults);
    this.inFlight.set(key, task);
    void task
      .finally(() => {
        if (this.inFlight.get(key) === task) this.inFlight.delete(key);
      })
      .catch(() => {});
    return task;
  }
  private async resolveInternal(
    binding: SideBinding,
    settings: SideSettings,
    defaults: SideAgentDefaults,
  ) {
    if (!settings.enabled) throw new Error("Side conversations disabled");
    if (!(await this.host.authorize(binding))) throw new Error("Side conversation unauthorized");
    const existing = await this.host.lookup(binding);
    if (existing) return existing;
    const parent = await this.host.parent(binding);
    const selected: SideAgentDefaults =
      settings.targetMode === "custom_provider"
        ? {
            ...defaults,
            provider: settings.provider ?? "",
            model: settings.model,
            thinkingOptionId: settings.thinkingOptionId,
          }
        : { ...defaults, ...parent };
    if (!selected.provider) throw new Error("Side conversation provider is not configured");
    if (!(await this.host.authorize(binding)))
      throw new Error("Side conversation authority changed");
    const result = await this.host.create({
      ...selected,
      binding,
      independent: true,
      parentAgentId: parent?.agentId,
      systemPrompt: parent?.agentId
        ? `Independent side conversation of parent ${parent.agentId}. History and queues are not shared. Read the parent through authorized Paseo session tools when needed; do not assume its contents.`
        : "Independent Lark side conversation. History and queues are not shared.",
    });
    await this.host.save(binding, result.agentId);
    return result;
  }
}
