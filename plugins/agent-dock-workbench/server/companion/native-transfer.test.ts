import { expect, test, vi } from "vitest";
import type { PaseoAgentHandle } from "@getpaseo/client";
import { PARENT_AGENT_ID_LABEL, PARENT_SERVER_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { fixture } from "./fixtures.js";
import { CompanionService } from "./service.js";

async function setup() {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "Main" });
  const planned = await f.service.command({
    type: "task.plan",
    title: "Task",
    notes: "",
    doneWhen: ["Evidence"],
    inheritCwd: false,
  });
  const started = await f.service.command({
    type: "task.start",
    taskId: planned.tasks[0].id,
    consent: false,
  });
  const chats = await f.service.command({
    type: "chat.open",
    title: "Carried chat",
    text: "Context",
    inheritCwd: false,
  });
  const proposal = await f.service.command({ type: "handoff.propose", reason: "Rotate" });
  const id = proposal.handoffs[0].id;
  return {
    ...f,
    id,
    task: f.handle(started.tasks[0].agentId!),
    chat: f.handle(chats.sideChats[0].agentId),
    confirm: () => f.service.command({ type: "handoff.confirm", handoffId: id, confirmed: true }),
  };
}

async function nativeChild(agent: PaseoAgentHandle, parent: string | null, serverId?: string) {
  const original = (await agent.refresh())!;
  const update = (id: string | null) =>
    vi.mocked(agent.refresh).mockResolvedValue({
      ...original,
      agent: {
        ...original.agent,
        labels: id
          ? {
              [PARENT_AGENT_ID_LABEL]: id,
              ...(serverId ? { [PARENT_SERVER_ID_LABEL]: serverId } : {}),
            }
          : {},
      },
    });
  update(parent);
  agent.setParent = vi.fn(async (target) => {
    update(typeof target === "string" ? target : (target?.agentId ?? null));
  });
  return vi.mocked(agent.setParent);
}

test("handoff persists task and chat native transfers before guarded retirement", async () => {
  const f = await setup();
  const taskTransfer = await nativeChild(f.task, "main", "local-host");
  const chatTransfer = await nativeChild(f.chat, "main");
  const archive = vi.mocked(f.handle("main").archive);
  archive.mockImplementationOnce(async (options) => {
    expect(options).toEqual({ requireNoChildren: true });
    const disk = await new CompanionService({ file: f.file, paseo: f.paseo }).snapshot();
    expect(
      disk.handoffs[0].steps
        .filter((step) => step.step === "native-transfer" && step.ok)
        .map((step) => step.detail),
    ).toEqual([f.task.id, f.chat.id]);
    expect((await f.task.refresh())!.agent.labels?.[PARENT_AGENT_ID_LABEL]).toBe(disk.mainAgentId);
    expect((await f.chat.refresh())!.agent.labels?.[PARENT_AGENT_ID_LABEL]).toBe(disk.mainAgentId);
    return { archivedAt: f.service.stamp() };
  });
  const state = await f.confirm();
  expect(state.handoffs[0]).toMatchObject({
    state: "completed",
    retirement: "archived",
    briefing: { state: "enqueued" },
  });
  expect(taskTransfer).toHaveBeenCalledWith(state.mainAgentId, {
    expectedParent: { serverId: "local-host", agentId: "main" },
  });
  expect(chatTransfer).toHaveBeenCalledWith(state.mainAgentId, { expectedParent: "main" });
});

test("partial native failure is durable and retries already transferred children with successor CAS", async () => {
  const f = await setup();
  const taskTransfer = await nativeChild(f.task, "main");
  const chatTransfer = await nativeChild(f.chat, "main");
  chatTransfer.mockRejectedValueOnce(new Error("Native CAS unavailable"));
  const state = await f.confirm();
  expect(state.handoffs[0]).toMatchObject({
    state: "completed",
    retirement: "failed",
    briefing: { state: "enqueued" },
  });
  expect(f.handle("main").archive).not.toHaveBeenCalled();
  expect(state.tasks[0].ownerAgentId).toBe(state.mainAgentId);
  expect(state.handoffs[0].steps).toContainEqual(
    expect.objectContaining({
      step: "native-transfer",
      ok: false,
      detail: expect.stringContaining(f.chat.id),
    }),
  );
  const restarted = new CompanionService({ file: f.file, paseo: f.paseo });
  expect((await restarted.snapshot()).handoffs[0].retirement).toBe("failed");
  const sends = f.calls.length;
  const creates = f.create.mock.calls.length;
  await restarted.recover();
  expect((await restarted.snapshot()).handoffs[0].retirement).toBe("archived");
  expect(taskTransfer).toHaveBeenLastCalledWith(state.mainAgentId, {
    expectedParent: state.mainAgentId,
  });
  expect(chatTransfer).toHaveBeenLastCalledWith(state.mainAgentId, { expectedParent: "main" });
  expect(f.create).toHaveBeenCalledTimes(creates);
  expect(f.calls).toHaveLength(sends);
});

test("independently adopted agents are not reparented", async () => {
  const f = await setup();
  const taskTransfer = await nativeChild(f.task, null);
  const chatTransfer = await nativeChild(f.chat, null);
  expect((await f.confirm()).handoffs[0].retirement).toBe("archived");
  expect(taskTransfer).not.toHaveBeenCalled();
  expect(chatTransfer).not.toHaveBeenCalled();
});

test("an unexpected native owner prevents retirement without overwriting the edge", async () => {
  const f = await setup();
  const taskTransfer = await nativeChild(f.task, "external-owner");
  const state = await f.confirm();
  expect(state.handoffs[0]).toMatchObject({
    state: "completed",
    retirement: "failed",
    briefing: { state: "enqueued" },
  });
  expect(taskTransfer).not.toHaveBeenCalled();
  expect(f.handle("main").archive).not.toHaveBeenCalled();
  expect((await f.task.refresh())!.agent.labels?.[PARENT_AGENT_ID_LABEL]).toBe("external-owner");
});
