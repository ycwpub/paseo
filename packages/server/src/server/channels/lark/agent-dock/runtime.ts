import {
  LarkAgentDockSettingsSchema,
  type LarkAgentDockSettings,
} from "@getpaseo/protocol/channel/lark/agent-dock-types";
import { LarkCapabilityLedger, capabilityKey } from "./ledger.js";
import {
  checkLarkAccess,
  checkLarkToolGate,
  type LarkAccessAuthority,
  type LarkOperator,
} from "./access.js";
import {
  executeFastCommand,
  groupSessionScope,
  matchSideChat,
  parseFastCommand,
  LarkSideConversations,
  type LarkFastControls,
  type LarkSideConversationHost,
  type SideAgentDefaults,
  type SideBinding,
} from "./commands.js";
import { LarkRegexTriggers, type RegexRule, type RegexMessage } from "./regex.js";
import {
  LarkReactionConfirmations,
  LarkPersonalReactionTriggers,
  type LarkReaction,
  type ReactionConfirmationHost,
  type PersonalReactionHost,
} from "./reactions.js";
import { LarkSessionGroupTools, type LarkGroupToolHost } from "./group-tools.js";
import {
  LarkOutputCards,
  LarkTurnSync,
  type LarkOutputHost,
  type LarkTurnSyncHost,
} from "./output.js";
import type { LarkCardAction, LarkCardActionResult } from "../lark-transport-types.js";

export interface LarkFeatureIncomingEvent {
  chatId: string;
  messageId: string;
  text: string;
  openId: string | null;
  chatType?: string | null;
  threadId?: string | null;
  rootMessageId?: string | null;
}
export interface LarkFeatureIncomingContext {
  operator: LarkOperator;
  agentId?: string;
  defaults: SideAgentDefaults;
  sideBinding: SideBinding;
}
export interface LarkFeatureIncomingHost extends LarkAccessAuthority {
  /** Resolve using native paired identity, lane and current credential revision; do not create an Agent just to parse a command. */
  resolve(
    botId: string,
    appId: string,
    event: LarkFeatureIncomingEvent,
  ): Promise<LarkFeatureIncomingContext | null>;
  reply(context: LarkFeatureIncomingContext, text: string, deliveryId: string): Promise<void>;
  /** Existing native lane/queue/createAgent/sendDirect path, including admission recheck. No main-stream fallback for topic scopes. */
  dispatch(
    context: LarkFeatureIncomingContext,
    input: {
      event: LarkFeatureIncomingEvent;
      prompt: string;
      agentId?: string;
      scope?: ReturnType<typeof groupSessionScope>;
      independent?: boolean;
      replyMode?: "main" | "thread";
    },
  ): Promise<void>;
}
export interface LarkAgentDockRuntimeOptions {
  filePath: string;
  incoming: LarkFeatureIncomingHost;
  fast?: LarkFastControls;
  side?: LarkSideConversationHost;
  regexDispatch?: ConstructorParameters<typeof LarkRegexTriggers>[1];
  reactions?: ReactionConfirmationHost;
  personalReactions?: PersonalReactionHost;
  /** Reaction payload lacks chat_id. Resolve through native message/binding authority, never a user-supplied guess. */
  reactionChat?: (
    botId: string,
    event: Omit<LarkReaction, "botId" | "chatId">,
  ) => Promise<string | null>;
  groupTools?: LarkGroupToolHost;
  output?: LarkOutputHost;
  sync?: LarkTurnSyncHost;
}

/** Composes feature metadata with native authorities; owns no second channel/session lifecycle. */
export class LarkAgentDockRuntime {
  readonly groupTools?: LarkSessionGroupTools;
  readonly output?: LarkOutputCards;
  readonly sync?: LarkTurnSync;
  readonly regex?: LarkRegexTriggers;
  private readonly side?: LarkSideConversations;
  private readonly reactions?: LarkReactionConfirmations;
  private personalReactions?: LarkPersonalReactionTriggers;
  private constructor(
    readonly ledger: LarkCapabilityLedger,
    private readonly options: LarkAgentDockRuntimeOptions,
  ) {
    if (options.side) this.side = new LarkSideConversations(options.side);
    if (options.groupTools) this.groupTools = new LarkSessionGroupTools(options.groupTools);
    if (options.regexDispatch) this.regex = new LarkRegexTriggers(ledger, options.regexDispatch);
    if (options.reactions)
      this.reactions = new LarkReactionConfirmations(ledger, options.reactions);
    if (options.personalReactions)
      this.personalReactions = new LarkPersonalReactionTriggers(ledger, options.personalReactions);
    if (options.output) this.output = new LarkOutputCards(ledger, options.output);
    if (options.sync) this.sync = new LarkTurnSync(ledger, options.sync);
  }
  static async open(options: LarkAgentDockRuntimeOptions): Promise<LarkAgentDockRuntime> {
    return new LarkAgentDockRuntime(await LarkCapabilityLedger.open(options.filePath), options);
  }
  capabilities() {
    return {
      incoming: true,
      fast: Boolean(this.options.fast),
      side: Boolean(this.side),
      regex: Boolean(this.regex),
      reaction: Boolean(this.reactions && this.options.reactionChat),
      personalReaction: Boolean(this.personalReactions && this.options.reactionChat),
      groupTools: Boolean(this.groupTools),
      output: Boolean(this.output),
      sync: Boolean(this.sync),
    };
  }
  async handleIncoming(
    botId: string,
    appId: string,
    event: LarkFeatureIncomingEvent,
    input: Parameters<typeof LarkAgentDockSettingsSchema.parse>[0],
  ): Promise<boolean> {
    const settings = LarkAgentDockSettingsSchema.parse(input ?? {});
    const fast = parseFastCommand(event.text);
    const sidePrompt = matchSideChat(event.text, settings.sideConversation);
    const scoped = settings.sessionScope && event.chatType?.toLowerCase() !== "p2p";
    const rules = settings.regexRules.filter(
      (rule) => rule.enabled && rule.chatId === event.chatId,
    );
    const restricted = this.restricted(settings);
    if (!fast && sidePrompt === null && !scoped && !rules.length && !restricted) return false;
    const context = await this.options.incoming.resolve(botId, appId, event);
    if (!this.matchesContext(context, botId, appId, event.chatId))
      throw new Error("Native Lark feature binding unavailable");
    const deliveryId = `lark-feature:${capabilityKey([botId, appId, event.chatId, event.messageId])}`;
    if (!(await checkLarkAccess(settings.access, context.operator, this.options.incoming))) {
      await this.options.incoming.reply(
        context,
        "Lark operator is not authorized for this operation.",
        deliveryId,
      );
      return true;
    }
    if (
      !fast &&
      sidePrompt === null &&
      rules.length &&
      (await this.handleRegex(context, event, settings, rules, deliveryId))
    )
      return true;
    if (fast) return this.handleFast(context, event, settings, fast, deliveryId);
    if (sidePrompt !== null)
      return this.handleSide(context, event, settings, sidePrompt, deliveryId);
    if (scoped) {
      const scope = groupSessionScope(
        {
          ...event,
          userOpenId:
            context.operator.operatorIdentity === "open_id" ? context.operator.operatorId : null,
        },
        settings.sessionScope!,
      );
      if (!(await checkLarkAccess(settings.access, context.operator, this.options.incoming)))
        throw new Error("Lark group scope authority changed");
      await this.options.incoming.dispatch(context, { event, prompt: event.text, scope });
      return true;
    }
    return false;
  }
  private matchesContext(
    context: LarkFeatureIncomingContext | null,
    botId: string,
    appId: string,
    chatId: string,
  ): context is LarkFeatureIncomingContext {
    return Boolean(
      context &&
      context.operator.botId === botId &&
      context.operator.appId === appId &&
      context.operator.chatId === chatId,
    );
  }
  private restricted(settings: LarkAgentDockSettings): boolean {
    const { access } = settings;
    return Boolean(
      access.allowedOpenIds.length ||
      access.allowedEmails.length ||
      access.allowedBotOpenIds.length ||
      !access.peerBotsAllowed,
    );
  }
  private async handleRegex(
    context: LarkFeatureIncomingContext,
    event: LarkFeatureIncomingEvent,
    settings: LarkAgentDockSettings,
    rules: LarkAgentDockSettings["regexRules"],
    deliveryId: string,
  ): Promise<boolean> {
    if (!this.regex) {
      await this.options.incoming.reply(
        context,
        "Native regex trigger dispatch authority is unavailable.",
        deliveryId,
      );
      return true;
    }
    let consumed = false;
    for (const rule of rules) {
      if (!(await checkLarkAccess(settings.access, context.operator, this.options.incoming)))
        throw new Error("Lark regex authority changed");
      const result = await this.regex.handle(
        { ...rule, botId: context.operator.botId, appId: context.operator.appId },
        {
          ...event,
          threadId: event.threadId ?? undefined,
          rootMessageId: event.rootMessageId ?? undefined,
          senderId: context.operator.operatorId,
          senderType: context.operator.operatorType === "user" ? "user" : "bot",
        },
      );
      consumed ||= Boolean(result.triggered || result.duplicate || result.uncertain);
    }
    return consumed;
  }
  private async handleFast(
    context: LarkFeatureIncomingContext,
    event: LarkFeatureIncomingEvent,
    settings: LarkAgentDockSettings,
    fast: NonNullable<ReturnType<typeof parseFastCommand>>,
    deliveryId: string,
  ): Promise<boolean> {
    if (!this.options.fast || !context.agentId) {
      await this.options.incoming.reply(
        context,
        "Fast mode requires an existing session with native option controls.",
        deliveryId,
      );
      return true;
    }
    const result = await executeFastCommand(this.options.fast, context.agentId, fast);
    await this.options.incoming.reply(context, result.text, deliveryId);
    if (
      result.ok &&
      result.prompt &&
      (await checkLarkAccess(settings.access, context.operator, this.options.incoming))
    )
      await this.options.incoming.dispatch(context, {
        event,
        prompt: result.prompt,
        agentId: context.agentId,
      });
    return true;
  }
  private async handleSide(
    context: LarkFeatureIncomingContext,
    event: LarkFeatureIncomingEvent,
    settings: LarkAgentDockSettings,
    prompt: string,
    deliveryId: string,
  ): Promise<boolean> {
    if (!this.side) {
      await this.options.incoming.reply(
        context,
        "Native independent side-conversation authority is unavailable.",
        deliveryId,
      );
      return true;
    }
    if (!prompt) {
      await this.options.incoming.reply(
        context,
        `Usage: ${settings.sideConversation.prefix} <question>`,
        deliveryId,
      );
      return true;
    }
    const side = await this.side.resolve(
      context.sideBinding,
      settings.sideConversation,
      context.defaults,
    );
    if (!(await checkLarkAccess(settings.access, context.operator, this.options.incoming)))
      throw new Error("Lark side-conversation authority changed");
    await this.options.incoming.dispatch(context, {
      event,
      prompt,
      agentId: side.agentId,
      independent: true,
    });
    return true;
  }
  attachPersonalReactions(host: PersonalReactionHost) {
    this.options.personalReactions = host;
    this.personalReactions = new LarkPersonalReactionTriggers(this.ledger, host);
  }
  async handleReaction(
    botId: string,
    event: Omit<LarkReaction, "botId" | "chatId">,
    settings: LarkAgentDockSettings,
  ) {
    const chatId = await this.options.reactionChat?.(botId, event);
    if (!chatId) return;
    const reaction = { ...event, botId, chatId };
    await this.reactions?.handle(reaction, settings.reactionConfirmation);
    for (const account of settings.personalReactions)
      await this.personalReactions?.handle(account.accountId, reaction, account);
  }
  async handleOutputAction(botId: string, action: LarkCardAction): Promise<LarkCardActionResult> {
    if (action.value.kind === "agent_dock_personal_route" && this.options.personalReactions?.action)
      return this.options.personalReactions.action(botId, action);
    const binding = this.output?.bindingForMessage(
      botId,
      action.appId,
      action.chatId,
      action.messageId,
    );
    if (!binding || Object.values(action.formValue).some((value) => typeof value !== "string"))
      return {
        toast: { type: "error", content: "Output card is unavailable or the response is invalid" },
      };
    const accepted = await this.output!.respond(
      { ...binding, messageId: action.messageId, operatorOpenId: action.userOpenId },
      {
        ...(typeof action.value.actionId === "string" ? { actionId: action.value.actionId } : {}),
        ...(Object.keys(action.formValue).length
          ? { fields: action.formValue as Record<string, string> }
          : {}),
      },
    );
    return {
      toast: {
        type: accepted ? "success" : "error",
        content: accepted ? "Response recorded" : "Output card is locked or unauthorized",
      },
    };
  }
  async trigger(
    rule: RegexRule,
    message: RegexMessage,
    triggerType: "realtime" | "backfill" = "realtime",
  ) {
    if (!this.regex) throw new Error("Native Lark regex dispatch authority unavailable");
    return this.regex.handle(rule, message, triggerType);
  }
  gate(
    settings: LarkAgentDockSettings,
    operator: LarkOperator,
    toolText: string,
    layer: "soft" | "hard",
  ) {
    return checkLarkToolGate(settings.access, operator, this.options.incoming, toolText, layer);
  }
  diagnostics(botId?: string) {
    return {
      capabilities: this.capabilities(),
      records: (["regex-hit", "reaction", "personal-reaction", "sync-card", "output-card"] as const)
        .flatMap((kind) => this.ledger.list(kind))
        .filter(
          (record) =>
            !botId ||
            record.data.botId === botId ||
            (record.data.binding as { botId?: string } | undefined)?.botId === botId ||
            (record.data.target as { botId?: string } | undefined)?.botId === botId,
        )
        .slice(-200),
    };
  }
}
