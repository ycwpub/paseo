import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  deriveLarkHistoryScope,
  LarkInvocationContextSchema,
  LarkInvocationContextStore,
  readLarkInvocationContext,
} from "./lark-invocation-context.js";
import { issueAgentLocalIdentityCredential } from "../../agent/agent-local-identity.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "lark-invocation-scope-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

test("scope derives from event identity and a forged chat scope cannot override a root", async () => {
  const identity = { threadId: null, rootMessageId: null, quotedMessageId: null };
  expect(deriveLarkHistoryScope(identity)).toBe("chat");
  expect(deriveLarkHistoryScope({ ...identity, threadId: "omt_thread" })).toBe("topic");
  expect(deriveLarkHistoryScope({ ...identity, rootMessageId: "om_root" })).toBe("topic");
  expect(deriveLarkHistoryScope({ ...identity, parentMessageId: "om_parent" })).toBe("unresolved");
  expect(deriveLarkHistoryScope({ ...identity, quotedMessageId: "om_quote" })).toBe("unresolved");
  const store = await LarkInvocationContextStore.open(home);
  const context = await store.create({
    ...identity,
    rootMessageId: "om_root",
    receivingBotId: "bot-one",
    receivingAppId: "cli_one",
    historyBotId: "bot-one",
    historyAppId: "cli_one",
    userId: null,
    chatId: "oc_chat",
    messageId: "om_current",
    beforeTime: 1000,
  });
  expect(context.historyScope).toBe("topic");
  expect(LarkInvocationContextSchema.safeParse({ ...context, historyScope: "chat" }).success).toBe(
    false,
  );
  expect(
    LarkInvocationContextSchema.safeParse({ ...context, historyScope: undefined }).success,
  ).toBe(false);
});

test("credentials authorize persisted contexts but never enter public prompts or invocation files", async () => {
  const store = await LarkInvocationContextStore.open(home);
  const bound = await store.bind(
    await store.create({
      receivingBotId: "bot-one",
      receivingAppId: "cli_one",
      historyBotId: "bot-one",
      historyAppId: "cli_one",
      userId: null,
      chatId: "oc_chat",
      messageId: "om_current",
      threadId: null,
      rootMessageId: "om_root",
      quotedMessageId: null,
      beforeTime: 1000,
    }),
    "agent-one",
    home,
  );
  const agentIdentityCredential = await issueAgentLocalIdentityCredential(home, "agent-one");
  expect(
    await readLarkInvocationContext({
      paseoHome: home,
      invocationId: bound.invocationId,
      agentId: "agent-one",
      agentIdentityCredential,
    }),
  ).toEqual(bound);
  const prompt = store.appendPrompt("Question", bound);
  expect(prompt).toContain('"historyScope":"topic"');
  expect(prompt).not.toContain(agentIdentityCredential);
  expect(prompt).not.toContain("agent-one");
  expect(
    readFileSync(
      path.join(home, "channels", "lark-invocations", `${bound.invocationId}.json`),
      "utf8",
    ),
  ).not.toContain(agentIdentityCredential);
});

test("unresolved parent identity is disclosed in the invocation prompt", async () => {
  const store = await LarkInvocationContextStore.open(home);
  const context = await store.create({
    receivingBotId: "bot-one",
    receivingAppId: "cli_one",
    historyBotId: "bot-one",
    historyAppId: "cli_one",
    userId: null,
    chatId: "oc_chat",
    messageId: "om_current",
    threadId: null,
    rootMessageId: null,
    quotedMessageId: null,
    parentMessageId: "om_parent",
    beforeTime: 1000,
  });
  expect(store.appendPrompt("Question", context)).toContain("history_scope_unresolved");
});

test("source authorized user binding is immutable, survives reload, and never derives from sender", async () => {
  const store = await LarkInvocationContextStore.open(home);
  const input = {
    receivingBotId: "bot-receiving",
    receivingAppId: "cli_receiving",
    historyBotId: "bot-source",
    historyAppId: "cli_source",
    userId: "ou_sender",
    userOpenId: "ou_sender",
    historyUserOpenId: "ou_authorized",
    chatId: "oc_private",
    messageId: "om_current",
    threadId: null,
    rootMessageId: null,
    quotedMessageId: null,
    beforeTime: 1000,
    userAccessToken: "NEVER_PERSIST_TOKEN",
  };
  const context = await store.create(input);
  expect(context.historyUserOpenId).toBe("ou_authorized");
  expect(Object.isFrozen(context)).toBe(true);
  const bound = await store.bind(context, "agent-one", home);
  const recovered = await readLarkInvocationContext({
    paseoHome: home,
    invocationId: bound.invocationId,
    agentId: "agent-one",
    agentIdentityCredential: await issueAgentLocalIdentityCredential(home, "agent-one"),
  });
  expect(recovered.historyUserOpenId).toBe("ou_authorized");
  expect(Object.isFrozen(recovered)).toBe(true);
  const serialized = readFileSync(
    path.join(home, "channels", "lark-invocations", `${bound.invocationId}.json`),
    "utf8",
  );
  expect(serialized).not.toContain("NEVER_PERSIST_TOKEN");
  expect(store.appendPrompt("Question", bound)).not.toContain("NEVER_PERSIST_TOKEN");
  const { historyUserOpenId: _binding, ...botInput } = input;
  expect(await store.create(botInput)).not.toHaveProperty("historyUserOpenId");
  expect(LarkInvocationContextSchema.safeParse({ ...bound, historyUserOpenId: "" }).success).toBe(
    false,
  );
});
