import { z } from "zod";
import { capabilityKey, type LarkCapabilityLedger } from "./ledger.js";
import type { LarkCardAction, LarkCardActionResult } from "../lark-transport-types.js";
import type { LarkReaction, PersonalReactionHost } from "./reactions.js";

type Dispatch = Parameters<PersonalReactionHost["dispatch"]>[0];
const Request = z.object({
  accountId: z.string(),
  event: z.object({
    botId: z.string(),
    appId: z.string(),
    chatId: z.string(),
    messageId: z.string(),
    emoji: z.string(),
    operatorId: z.string(),
    operatorIdentity: z.literal("open_id"),
    operatorType: z.literal("user"),
  }),
  message: z.object({
    messageId: z.string(),
    chatId: z.string(),
    text: z.string(),
    threadId: z.string().optional(),
    rootMessageId: z.string().optional(),
  }),
  prompt: z.string(),
  deliveryId: z.string(),
  fence: z.string(),
});
export interface LarkNativePersonalHost {
  /** Connected account version, listening policy and current bot/operator authority. */
  fence(accountId: string, event: LarkReaction): Promise<string | null>;
  message: PersonalReactionHost["message"];
  card(input: Dispatch, card: Record<string, unknown>): Promise<{ messageId: string }>;
  main(input: Dispatch): Promise<string | null>;
  independent(input: Dispatch): Promise<string>;
  /** Dispatch locally only. Personal emoji turns must not automatically reply to Lark. */
  run(agentId: string, input: Dispatch): Promise<void>;
}
export class LarkNativePersonalReactions implements PersonalReactionHost {
  constructor(
    private readonly ledger: LarkCapabilityLedger,
    private readonly host: LarkNativePersonalHost,
  ) {}
  async authorize(accountId: string, event: LarkReaction) {
    return (await this.host.fence(accountId, event)) !== null;
  }
  message(accountId: string, event: LarkReaction) {
    return this.host.message(accountId, event);
  }
  async dispatch(input: Dispatch) {
    const fence = await this.host.fence(input.accountId, input.event);
    if (!fence) throw new Error("Personal reaction account unavailable");
    if (input.route !== "ask") return this.run(input, fence);
    const key = capabilityKey(["route", input.deliveryId]);
    if (!(await this.ledger.claim("personal-reaction", key, { request: { ...input, fence } })))
      return;
    const receipt = await this.host.card(input, {
      schema: "2.0",
      header: { title: { tag: "plain_text", content: "Lark reaction: choose a session" } },
      body: {
        elements: [
          {
            tag: "markdown",
            content: "Run in the main session or an independent session. Results stay in Paseo.",
          },
          {
            tag: "column_set",
            columns: ["main", "independent"].map((route) => ({
              tag: "column",
              width: "weighted",
              weight: 1,
              elements: [
                {
                  tag: "button",
                  text: {
                    tag: "plain_text",
                    content: route === "main" ? "Main session" : "Independent session",
                  },
                  value: { kind: "agent_dock_personal_route", key, route },
                },
              ],
            })),
          },
        ],
      },
    });
    await this.ledger.set("personal-reaction", key, "complete", {
      request: { ...input, fence },
      messageId: receipt.messageId,
    });
  }
  private async run(input: Dispatch, fence: string) {
    if ((await this.host.fence(input.accountId, input.event)) !== fence)
      throw new Error("Personal reaction account changed");
    const agentId =
      input.route === "main" ? await this.host.main(input) : await this.host.independent(input);
    if (!agentId) throw new Error("No main session is bound to this personal account");
    if ((await this.host.fence(input.accountId, input.event)) !== fence)
      throw new Error("Personal reaction account changed");
    await this.host.run(agentId, input);
  }
  async action(botId: string, action: LarkCardAction): Promise<LarkCardActionResult> {
    const parsed = z
      .object({ key: z.string(), route: z.enum(["main", "independent"]) })
      .safeParse(action.value);
    const denied: LarkCardActionResult = {
      toast: { type: "error", content: "Reaction route is unavailable, locked, or unauthorized" },
    };
    if (!parsed.success) return denied;
    const record = this.ledger.get("personal-reaction", parsed.data.key);
    const request = Request.safeParse(record?.data.request);
    if (
      record?.state !== "complete" ||
      !request.success ||
      record.data.messageId !== action.messageId
    )
      return denied;
    const { event, fence } = request.data;
    if (
      event.botId !== botId ||
      event.appId !== action.appId ||
      event.chatId !== action.chatId ||
      event.operatorId !== action.userOpenId
    )
      return denied;
    if ((await this.host.fence(request.data.accountId, event)) !== fence) return denied;
    const key = capabilityKey(["route-choice", parsed.data.key]);
    if (!(await this.ledger.claim("personal-reaction", key, { route: parsed.data.route })))
      return denied;
    try {
      await this.run({ ...request.data, route: parsed.data.route }, fence);
      await this.ledger.set("personal-reaction", key, "complete", { route: parsed.data.route });
      return { toast: { type: "success", content: "Reaction dispatched to Paseo" } };
    } catch {
      await this.ledger.set("personal-reaction", key, "uncertain", { route: parsed.data.route });
      return denied;
    }
  }
}
