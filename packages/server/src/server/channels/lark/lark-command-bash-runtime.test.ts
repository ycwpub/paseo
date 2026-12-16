import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { LarkCommandRuntime } from "./lark-command-runtime.js";
import { LarkCommandStore } from "./lark-command-store.js";
import { runLarkGroupProcessorBash } from "./lark-group-processor-bash.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
const event: NormalizedLarkMessageEvent = {
  eventId: "event",
  messageId: "message",
  chatId: "chat",
  chatType: "group",
  rootMessageId: null,
  threadId: null,
  openId: "human",
  unionId: null,
  displayName: "本人",
  topicName: "群",
  text: "request",
  createTime: Date.now(),
};
async function fixture(script: string) {
  const home = await mkdtemp(path.join(os.tmpdir(), "lark-command-bash-"));
  homes.push(home);
  const store = await LarkCommandStore.open(home);
  const run = vi.fn(async () => ({ agentId: "unexpected-agent", text: "unexpected-reply" }));
  const reply = vi.fn(async () => "reply");
  const runBash = vi.fn(async (input: import("./lark-command-runtime.js").LarkCommandRunInput) =>
    runLarkGroupProcessorBash({
      script: input.execution.configurationSnapshot.bashScript!,
      cwd: home,
      signal: input.admission.signal,
    }),
  );
  const runtime = new LarkCommandRuntime({
    store,
    validate: async () => {},
    changed: () => {},
    run,
    runBash,
    reply,
    cancel: async () => {},
  });
  await runtime.initialize();
  const config = await runtime.create({
    name: "脚本",
    description: "",
    botId: "bot",
    command: "c1",
    enabled: true,
    processingType: "bash",
    bashScript: script,
    target: { kind: "workspace", cwd: home, projectId: "project", workspaceId: null },
    prompt: "",
  });
  return { runtime, store, config, run, reply, runBash, home };
}
test.each([0, 7])(
  "records Bash exit %i and output without creating an Agent or replying",
  async (exitCode) => {
    const h = await fixture(`printf ' output\\n'; printf ' error\\n' >&2; exit ${exitCode}`);
    await h.runtime.execute(h.config, event);
    expect(h.run).not.toHaveBeenCalled();
    expect(h.reply).not.toHaveBeenCalled();
    expect(h.runBash).toHaveBeenCalledOnce();
    expect(h.store.listExecutions()[0]).toMatchObject({
      status: exitCode === 0 ? "completed" : "failed",
      agentId: null,
      replyMessageId: null,
      bashResult: { stdout: " output\n", stderr: " error\n", exitCode },
    });
    await h.runtime.execute(h.config, event);
    expect(h.runBash).toHaveBeenCalledOnce();
    expect((await LarkCommandStore.open(h.home)).listExecutions()).toEqual(
      h.store.listExecutions(),
    );
  },
);
test("pause cancels a running Bash process and preserves paused state", async () => {
  const h = await fixture("printf started; sleep 30");
  const running = h.runtime.execute(h.config, event);
  await vi.waitFor(() => expect(h.runBash).toHaveBeenCalledOnce());
  const execution = h.store.listExecutions()[0]!;
  await h.runtime.mutateExecutions("pause", {
    configId: h.config.id,
    executionIds: [execution.id],
  });
  await running;
  expect(h.store.getExecution(execution.id)?.status).toBe("paused");
  expect(h.reply).not.toHaveBeenCalled();
});
test.each(["execution", "config", "stop"])(
  "%s cancellation reaps Bash children without replying",
  async (operation) => {
    const h = await fixture('sleep 30 & child=$!; printf "%s" "$child" > child; wait');
    const running = h.runtime.execute(h.config, event);
    let child = 0;
    await vi.waitFor(async () => {
      child = Number(await readFile(path.join(h.home, "child"), "utf8"));
      expect(child).toBeGreaterThan(0);
    });
    const id = h.store.listExecutions()[0]!.id;
    if (operation === "execution")
      await h.runtime.mutateExecutions("delete", { configId: h.config.id, executionIds: [id] });
    else if (operation === "config") await h.runtime.delete(h.config.id);
    else await h.runtime.stop();
    await running;
    await vi.waitFor(() => expect(() => process.kill(child, 0)).toThrow());
    expect(h.run).not.toHaveBeenCalled();
    expect(h.reply).not.toHaveBeenCalled();
    if (operation === "execution") expect(h.store.getExecution(id)).toBeNull();
    else expect(h.store.getExecution(id)?.status).toBe("cancelled");
  },
);
test("restart cancels persisted running Bash and never replays the source message", async () => {
  const h = await fixture("printf replayed");
  const execution = await h.store.admitExecution(
    {
      configId: h.config.id,
      messageId: event.messageId,
      request: event.text,
      attachments: [],
      chatId: event.chatId,
      chatName: null,
      rootId: null,
      threadId: null,
      senderOpenId: event.openId,
      senderName: null,
    },
    new Date().toISOString(),
    h.config,
  );
  await h.store.updateExecution(
    execution!.id,
    { status: "running", startedAt: new Date().toISOString() },
    new Date().toISOString(),
  );
  await h.runtime.initialize();
  await h.runtime.execute(h.config, event);
  expect(h.store.getExecution(execution!.id)?.status).toBe("cancelled");
  expect(h.runBash).not.toHaveBeenCalled();
  expect(h.reply).not.toHaveBeenCalled();
});
