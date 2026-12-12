import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createPaseoApi, type PaseoAgentUpdate } from "@getpaseo/client";
import { PARENT_AGENT_ID_LABEL, PARENT_SERVER_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { createDaemonTestContext } from "../test-utils/daemon-test-context.js";
import { CompanionService } from "../../../../../plugins/agent-dock-workbench/server/companion/service.js";

test("public SDK transfers native ownership over the wire without replacing runtime or history", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "paseo-parent-sdk-"));
  const ctx = await createDaemonTestContext({
    pluginsEnabled: false,
    relayEnabled: false,
    mcpEnabled: false,
  });
  const api = createPaseoApi(ctx.client);
  const updates: PaseoAgentUpdate[] = [];
  const unsubscribe = api.agents.subscribe((update) => updates.push(update));
  try {
    await api.agents.list({ subscribe: {} });
    expect(ctx.client.getLastServerInfoMessage()?.features?.agentParentTransfer).toBe(true);
    const old = await api.agents.create({
      cwd,
      config: { provider: "codex/gpt-5.4-mini", modeId: "full-access" },
    });
    const workspace = api.workspaces.ref(old.workspaceId!);
    const successor = await workspace.agents.create({
      config: { provider: "codex/gpt-5.4-mini", modeId: "full-access" },
    });
    const child = await workspace.agents.create({
      config: { provider: "codex/gpt-5.4-mini", modeId: "full-access" },
      parent: old.id,
      background: false,
    });
    await child.run("Say native transfer history", { timeoutMs: 5_000 });
    const history = await child.timeline.refetch();
    expect(history.entries.length).toBeGreaterThan(0);
    const queue = await child.queue.list();
    const manager = ctx.daemon.daemon.agentManager;
    const live = manager.getAgent(child.id)!;
    const session = live.session;
    const permissions = live.pendingPermissions;
    const lifecycle = live.lifecycle;
    await expect(old.archive({ requireNoChildren: true })).rejects.toThrow(/still has children/);
    await child.setParent(successor.address, { expectedParent: old.id });
    const native = (await child.refresh())!.agent;
    expect(native.labels).toMatchObject({
      [PARENT_AGENT_ID_LABEL]: successor.id,
      [PARENT_SERVER_ID_LABEL]: successor.address.serverId,
    });
    await expect
      .poll(() =>
        updates.some(
          (update) =>
            update.kind === "upsert" &&
            update.agent.id === child.id &&
            update.agent.labels?.[PARENT_AGENT_ID_LABEL] === successor.id,
        ),
      )
      .toBe(true);
    expect(live.session).toBe(session);
    expect(live.pendingPermissions).toBe(permissions);
    expect(live.lifecycle).toBe(lifecycle);
    expect((await child.timeline.refetch()).entries).toEqual(history.entries);
    expect(await child.queue.list()).toEqual(queue);
    await expect(child.setParent(old.id, { expectedParent: old.id })).rejects.toThrow(
      /compare|changed/,
    );
    await expect(
      child.setParent(
        { ...old.address, serverId: "foreign-host" },
        { expectedParent: successor.id },
      ),
    ).rejects.toThrow(/Cross-host/);
    await old.archive({ requireNoChildren: true });
    expect((await child.refresh())!.agent.archivedAt).toBeNull();
    expect((await child.timeline.refetch()).entries).toEqual(history.entries);
    await child.setParent(null, { expectedParent: successor.address });
    expect((await child.refresh())!.agent.labels?.[PARENT_AGENT_ID_LABEL]).toBeUndefined();

    const busy = await workspace.agents.create({
      config: { provider: "codex/gpt-5.4-mini", modeId: "default" },
      parent: successor.id,
      background: false,
    });
    await busy.send("echo hello", { messageId: "awaiting-permission" });
    await expect.poll(async () => (await busy.refresh())!.agent.pendingPermissions.length).toBe(1);
    await busy.send("Keep this queued", {
      messageId: "queued-during-transfer",
      activeTurnBehavior: "queue",
    });
    await expect.poll(async () => (await busy.queue.list()).items.length).toBe(1);
    const pending = manager.getAgent(busy.id)!;
    const pendingSession = pending.session;
    const pendingTurn = pending.activeTurnId;
    const pendingPermissions = new Map(pending.pendingPermissions);
    const pendingQueue = await busy.queue.list();
    const pendingHistory = await busy.timeline.refetch();
    await busy.setParent(child.id, { expectedParent: successor.id });
    expect(pending.session).toBe(pendingSession);
    expect(pending.activeTurnId).toBe(pendingTurn);
    expect(pending.pendingPermissions).toEqual(pendingPermissions);
    expect(await busy.queue.list()).toEqual(pendingQueue);
    expect((await busy.timeline.refetch()).entries).toEqual(pendingHistory.entries);
    await ctx.client.cancelAgent(busy.id);
    const stopped = (await busy.refresh())!.agent;
    const stoppedQueue = await busy.queue.list();
    expect(stopped.activeTurn).toBeNull();
    await busy.setParent(successor.id, { expectedParent: child.id });
    const after = (await busy.refresh())!.agent;
    expect(after.status).toBe(stopped.status);
    expect(after.activeTurn).toEqual(stopped.activeTurn);
    expect(after.pendingPermissions).toEqual(stopped.pendingPermissions);
    expect(await busy.queue.list()).toEqual(stoppedQueue);
  } finally {
    unsubscribe();
    await api.dispose();
    await ctx.cleanup();
    await rm(cwd, { recursive: true, force: true });
  }
}, 30_000);

test("companion handoff creates a same-workspace successor and transfers real native children before retirement", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "paseo-native-handoff-"));
  const ctx = await createDaemonTestContext({
    pluginsEnabled: false,
    relayEnabled: false,
    mcpEnabled: false,
  });
  const api = createPaseoApi(ctx.client);
  try {
    const old = await api.agents.create({
      cwd,
      config: { provider: "codex/gpt-5.4-mini", modeId: "full-access" },
    });
    const service = new CompanionService({ file: join(cwd, "companion.json"), paseo: api });
    await service.command({ type: "main.adopt", agentId: old.id, name: "Main" });
    const planned = await service.command({
      type: "task.plan",
      title: "Carried task",
      notes: "Preserve native history",
      doneWhen: ["Evidence"],
      inheritCwd: false,
    });
    const started = await service.command({
      type: "task.start",
      taskId: planned.tasks[0].id,
      consent: false,
    });
    const child = api.agents.ref(started.tasks[0].agentId!);
    await child.waitForFinish(5_000);
    const before = (await child.refresh())!.agent;
    const session = ctx.daemon.daemon.agentManager.getAgent(child.id)!.session;
    const history = await child.timeline.refetch();
    const proposal = await service.command({ type: "handoff.propose", reason: "Rotate" });
    const completed = await service.command({
      type: "handoff.confirm",
      handoffId: proposal.handoffs[0].id,
      confirmed: true,
    });
    expect(completed.handoffs[0]).toMatchObject({
      state: "completed",
      retirement: "archived",
      briefing: { state: "enqueued" },
    });
    const successor = (await api.agents.ref(completed.mainAgentId!).refresh())!.agent;
    expect(successor.workspaceId).toBe(old.workspaceId);
    const after = (await child.refresh())!.agent;
    expect(after.id).toBe(before.id);
    expect(after.archivedAt).toBeNull();
    expect(after.labels?.[PARENT_AGENT_ID_LABEL]).toBe(successor.id);
    expect(ctx.daemon.daemon.agentManager.getAgent(child.id)!.session).toBe(session);
    expect((await child.timeline.refetch()).entries).toEqual(history.entries);
    expect((await old.refresh())!.agent.archivedAt).toBeTruthy();
    expect(completed.handoffs[0].steps).toContainEqual(
      expect.objectContaining({ step: "native-transfer", ok: true, detail: child.id }),
    );
  } finally {
    await api.dispose();
    await ctx.cleanup();
    await rm(cwd, { recursive: true, force: true });
  }
}, 30_000);
