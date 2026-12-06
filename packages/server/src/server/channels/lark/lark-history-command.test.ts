import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import pino from "pino";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { LarkChannelStore } from "./lark-channel-store.js";
import { runLocalLarkHistory } from "./lark-history-command.js";
import { LarkInvocationContextStore } from "./lark-invocation-context.js";
import type { LarkHistoryTransport } from "./lark-invocation-history.js";
import { issueAgentLocalIdentityCredential } from "../../agent/agent-local-identity.js";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "lark-history-command-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

async function harness() {
  const store = await LarkChannelStore.open({ paseoHome: home, logger: pino({ level: "silent" }) });
  const original = await store.configure({
    createNew: true,
    appId: "cli_original",
    appSecret: "original-secret",
  });
  const receiving = await store.configure({
    createNew: true,
    appId: "cli_receiving",
    appSecret: "receiving-secret",
  });
  const unrelated = await store.configure({
    createNew: true,
    appId: "cli_default",
    appSecret: "default-secret",
  });
  for (const bot of [original, receiving, unrelated]) await store.setEnabled(bot.id, true);
  const invocations = await LarkInvocationContextStore.open(home);
  const context = await invocations.bind(
    await invocations.create({
      receivingBotId: receiving.id,
      receivingAppId: "cli_receiving",
      historyBotId: original.id,
      historyAppId: "cli_original",
      userId: "ou_user",
      chatId: "oc_chat",
      threadId: "omt_thread",
      rootMessageId: "om_root",
      messageId: "om_current",
      quotedMessageId: "om_quote",
      beforeTime: 2000,
    }),
    "agent-one",
    home,
  );
  const api: LarkHistoryTransport = {
    list: async () => ({ items: [], nextToken: null }),
    get: async (id) => ({
      message_id: id,
      chat_id: "oc_chat",
      thread_id: "omt_thread",
      create_time: "1000",
      body: { content: JSON.stringify({ file_key: "file_1", file_name: "report.pdf" }) },
    }),
    resource: async () => Readable.from([Buffer.from("pdf-bytes")]),
  };
  const factory = vi.fn(() => api);
  const agentIdentityCredential = await issueAgentLocalIdentityCredential(home, "agent-one");
  return { store, original, receiving, unrelated, context, factory, agentIdentityCredential };
}

test("local CLI service reads only original bot for a relay, never active/default bot, with no credentials in output", async () => {
  const { context, factory, agentIdentityCredential } = await harness();
  const result = await runLocalLarkHistory(
    {
      paseoHome: home,
      invocationId: context.invocationId,
      agentId: "agent-one",
      agentIdentityCredential,
      operation: "index",
    },
    factory,
  );
  expect(factory).toHaveBeenCalledWith(expect.objectContaining({ appId: "cli_original" }));
  expect(JSON.stringify(result)).not.toContain("secret");
  expect(JSON.stringify(result)).not.toContain(agentIdentityCredential);
  expect(result.context.receivingAppId).toBe("cli_receiving");
  expect(result.context.historyAppId).toBe("cli_original");
});

test("deleted or reconfigured invocation bot fails closed before a network read", async () => {
  const { store, original, context, factory, agentIdentityCredential } = await harness();
  await store.configure({ botId: original.id, appId: "cli_replacement" });
  await expect(
    runLocalLarkHistory(
      {
        paseoHome: home,
        invocationId: context.invocationId,
        agentId: "agent-one",
        agentIdentityCredential,
        operation: "index",
      },
      factory,
    ),
  ).rejects.toThrow("refusing unrelated bot fallback");
  expect(factory).not.toHaveBeenCalled();
});

test("scoped attachment is materialized as a local private file, not sent to Lark", async () => {
  const { context, factory, agentIdentityCredential } = await harness();
  const result = await runLocalLarkHistory(
    {
      paseoHome: home,
      invocationId: context.invocationId,
      agentId: "agent-one",
      agentIdentityCredential,
      operation: "attachment",
      messageId: "om_quote",
      key: "file_1",
    },
    factory,
  );
  expect(result.attachment?.path).toMatch(/\.pdf$/u);
  expect(await readFile(result.attachment!.path, "utf8")).toBe("pdf-bytes");
  expect(result.attachment?.sizeBytes).toBe(9);
});

test("generated Skill is discoverable by all supported providers and has no credentials", async () => {
  const { agentIdentityCredential } = await harness();
  for (const root of [".agents", ".claude", ".codex", ".trae"]) {
    const skill = await readFile(
      path.join(home, root, "skills", "lark-conversation-history", "SKILL.md"),
      "utf8",
    );
    expect(skill).toContain("paseo lark history index");
    expect(skill).toContain("PASEO_AGENT_ID");
    expect(skill).toContain("trusted-local-process");
    expect(skill).toContain("not authentication");
    expect(skill).not.toContain("original-secret");
    expect(skill).not.toContain(agentIdentityCredential);
  }
});

test("changing the routing ID to a different context's owner cannot reuse another agent's credential", async () => {
  const { context, factory, agentIdentityCredential } = await harness();
  const invocations = await LarkInvocationContextStore.open(home);
  const other = await invocations.bind(
    await invocations.create({ ...context, messageId: "om_other" }),
    "agent-two",
    home,
  );
  await expect(
    runLocalLarkHistory(
      {
        paseoHome: home,
        invocationId: other.invocationId,
        agentId: "agent-two",
        agentIdentityCredential,
        operation: "index",
      },
      factory,
    ),
  ).rejects.toThrow("identity credential");
  expect(factory).not.toHaveBeenCalled();
  const result = await runLocalLarkHistory(
    {
      paseoHome: home,
      invocationId: other.invocationId,
      agentId: "agent-two",
      agentIdentityCredential: await issueAgentLocalIdentityCredential(home, "agent-two"),
      operation: "index",
    },
    factory,
  );
  expect(result.context.agentId).toBe("agent-two");
});

test("environment ID alone cannot authorize the local history service", async () => {
  const { context, factory } = await harness();
  await expect(
    runLocalLarkHistory(
      {
        paseoHome: home,
        invocationId: context.invocationId,
        agentId: "agent-one",
        operation: "index",
      },
      factory,
    ),
  ).rejects.toThrow("identity credential");
  expect(factory).not.toHaveBeenCalled();
});
