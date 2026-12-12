import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LarkCapabilityLedger } from "./ledger.js";
import { diagnoseRegex, renderRegexPrompt, LarkRegexTriggers } from "./regex.js";
import {
  LarkReactionConfirmations,
  LarkPersonalReactionTriggers,
  normalizeReactionEvent,
} from "./reactions.js";
import { checkLarkAccess, checkLarkToolGate } from "./access.js";

const directories: string[] = [];
async function ledger() {
  const dir = await mkdtemp(path.join(tmpdir(), "paseo-lark-deltas-"));
  directories.push(dir);
  return LarkCapabilityLedger.open(path.join(dir, "ledger.json"));
}
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
const identity = {
  botId: "b",
  appId: "app",
  chatId: "c",
  messageId: "m",
  operatorId: "ou_u",
  operatorType: "user" as const,
  operatorIdentity: "open_id" as const,
  emoji: "THUMBSUP",
};

describe("native Lark trigger deltas", () => {
  it("isolates regex execution and reports all bounded match spans", async () => {
    expect(await diagnoseRegex("ERR\\d+", "i", "err12 and ERR3")).toMatchObject({
      valid: true,
      spans: [
        { start: 0, end: 5, text: "err12" },
        { start: 10, end: 14, text: "ERR3" },
      ],
    });
    expect(await diagnoseRegex("[", "i", "text")).toMatchObject({ valid: false });
    expect(await diagnoseRegex("x", "g", "x")).toMatchObject({ valid: false });
    expect(await diagnoseRegex("(a+)+$", "", "a".repeat(8000) + "!")).toMatchObject({
      valid: false,
    });
    expect(
      renderRegexPrompt("{{matchedText}} {{messageText}} {{unknown}}", {
        matchedText: "$&",
        messageText: "{{chatId}}",
      }),
    ).toBe("$& {{chatId}} {{unknown}}");
  });
  it("claims a thread before dispatch and persists hit diagnostics across reopen", async () => {
    const store = await ledger();
    const dispatch = vi.fn(async () => ({ agentId: "a" }));
    const triggers = new LarkRegexTriggers(store, dispatch);
    const rule = {
      id: "r",
      botId: "b",
      appId: "app",
      chatId: "c",
      enabled: true,
      pattern: "ERR",
      flags: "i",
      promptTemplate: "Fix {{matchedText}}",
      replyMode: "thread" as const,
      threadPolicy: "first_only" as const,
      ignoreBots: true,
      ignoredSenderIds: [],
    };
    const message = {
      messageId: "m",
      chatId: "c",
      rootMessageId: "root",
      text: "ERR",
      senderId: "u",
      senderType: "user" as const,
    };
    await Promise.all([
      triggers.handle(rule, message),
      triggers.handle(rule, { ...message, messageId: "m2" }),
    ]);
    expect(dispatch).toHaveBeenCalledOnce();
    const reopened = await LarkCapabilityLedger.open(store.filePath);
    await new LarkRegexTriggers(reopened, dispatch).handle(rule, { ...message, messageId: "m3" });
    expect(dispatch).toHaveBeenCalledOnce();
    expect(reopened.list("regex-hit")[0]).toMatchObject({
      data: { matchedText: "ERR", spans: [{ start: 0, end: 3, text: "ERR" }], status: "triggered" },
    });
  });
  it("normalizes only trusted event identities", () => {
    expect(
      normalizeReactionEvent({
        header: { app_id: "app" },
        event: {
          message_id: "m",
          reaction_type: { emoji_type: "THUMBSUP" },
          operator_type: "user",
          user_id: { user_id: "not-open" },
        },
      }),
    ).toMatchObject({ operatorId: "not-open", operatorIdentity: "user_id" });
  });
  it("locks confirmations to their authorized operator and target, including restart dedupe", async () => {
    const store = await ledger();
    const submit = vi.fn(async () => {});
    const target = {
      id: "permission:p",
      botId: "b",
      appId: "app",
      chatId: "c",
      messageId: "m",
      agentId: "a",
      operatorOpenId: "ou_u",
      pending: true,
      kind: "permission" as const,
    };
    const host = {
      target: async () => target,
      authorize: async () => true,
      submit,
      ack: vi.fn(async () => {}),
    };
    const confirmations = new LarkReactionConfirmations(store, host);
    expect(await confirmations.handle({ ...identity, operatorId: "ou_other" })).toMatchObject({
      outcome: "ignored",
      reason: "operator_lock",
    });
    await Promise.all([
      confirmations.handle(identity),
      confirmations.handle({ ...identity, emoji: "DONE" }),
    ]);
    expect(submit).toHaveBeenCalledOnce();
    await new LarkReactionConfirmations(
      await LarkCapabilityLedger.open(store.filePath),
      host,
    ).handle(identity);
    expect(submit).toHaveBeenCalledOnce();
    expect(await confirmations.handle({ ...identity, operatorIdentity: "user_id" })).toMatchObject({
      outcome: "ignored",
      reason: "identity_unresolved",
    });
  });
  it("does not re-dispatch an uncertain personal reaction and keeps account ownership", async () => {
    const store = await ledger();
    const dispatch = vi.fn(async () => {
      throw new Error("network after acceptance");
    });
    const host = {
      authorize: async () => true,
      message: async () => ({ messageId: "m", chatId: "c", text: "question" }),
      dispatch,
    };
    const trigger = new LarkPersonalReactionTriggers(store, host);
    const settings = {
      enabled: true,
      emoji: "THUMBSUP",
      route: "independent" as const,
      ignoreBots: true,
    };
    await trigger.handle("account", identity, settings);
    expect(await trigger.handle("account", identity, settings)).toMatchObject({
      outcome: "ignored",
      reason: "dispatch_uncertain",
    });
    expect(dispatch).toHaveBeenCalledOnce();
  });
  it("intersects existing authority with separate ordinary and high-risk lists", async () => {
    const policy = {
      allowedOpenIds: ["ou_u"],
      allowedEmails: [],
      allowedBotOpenIds: [],
      peerBotsAllowed: false,
      highRiskAllowedOpenIds: ["ou_admin"],
      highRiskAllowedEmails: [],
      gateEnabled: true,
      softGateEnabled: true,
      hardGateEnabled: true,
      highRiskPattern: "rm\\s+-rf",
    };
    const authority = { authorize: async () => true, emails: async () => [] };
    expect(await checkLarkAccess(policy, identity, authority)).toBe(true);
    expect(await checkLarkAccess(policy, { ...identity, operatorId: "ou_admin" }, authority)).toBe(
      false,
    );
    expect(await checkLarkToolGate(policy, identity, authority, "rm -rf /", "hard")).toMatchObject({
      allow: false,
    });
    expect(
      await checkLarkToolGate(
        policy,
        { ...identity, operatorId: "ou_admin" },
        authority,
        "rm -rf /",
        "hard",
      ),
    ).toMatchObject({ allow: true });
    expect(
      await checkLarkAccess(policy, identity, { ...authority, authorize: async () => false }),
    ).toBe(false);
  });
});
