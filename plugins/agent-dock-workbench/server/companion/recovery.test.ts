import { expect, test, vi } from "vitest";
import { companionStateSchema } from "../../shared/companion.js";
import { fixture } from "./fixtures.js";
import { CompanionService } from "./service.js";
import { collectFileRefs } from "./recovery.js";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";

async function taskFixture() {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "Main" });
  const planned = await f.service.command({
    type: "task.plan",
    title: "Task",
    notes: "",
    doneWhen: ["Evidence"],
    inheritCwd: false,
  });
  const state = await f.service.command({
    type: "task.start",
    taskId: planned.tasks[0].id,
    consent: false,
  });
  return { ...f, task: state.tasks[0] };
}

test("an identity-less hook cannot consume the matched task turn", async () => {
  const f = await taskFixture();
  await f.service.onTurn(f.task.agentId!, "turn", { kind: "completed" }, null);
  expect((await f.service.snapshot()).processedTurns).not.toContain(`${f.task.agentId}:turn`);
  await f.service.onTurn(f.task.agentId!, "turn", { kind: "completed" }, f.task.dispatch!.key);
  expect((await f.service.snapshot()).tasks[0].state).toBe("review");
});

test.each([false, true])(
  "recovery paginates matched history and rejects changed epochs: %s",
  async (changedEpoch) => {
    const f = await taskFixture();
    const timeline = f.handle(f.task.agentId!).timeline;
    const base = {
      ...(await timeline.refetch()),
      error: null,
      gap: false,
      staleCursor: false,
      reset: false,
      hasNewer: false,
    };
    const row = {
      provider: "codex",
      timestamp: f.service.stamp(),
      sourceSeqRanges: [],
      collapsed: [],
      turnId: "matched",
    };
    vi.mocked(timeline.refetch)
      .mockResolvedValueOnce({
        ...base,
        epoch: "original",
        hasOlder: true,
        startCursor: { epoch: "original", seq: 2 },
        entries: [
          { ...row, seqStart: 2, seqEnd: 2, item: { type: "assistant_message", text: "Evidence" } },
        ],
      })
      .mockResolvedValueOnce({
        ...base,
        epoch: changedEpoch ? "changed" : "original",
        hasOlder: false,
        startCursor: { epoch: "original", seq: 1 },
        entries: [
          {
            ...row,
            seqStart: 1,
            seqEnd: 1,
            item: { type: "user_message", text: "Task", clientMessageId: f.task.dispatch!.key },
          },
        ],
      });
    await f.service.recover();
    const state = await f.service.snapshot();
    expect(state.tasks[0].state).toBe(changedEpoch ? "running" : "review");
    expect(
      state.recoveryAudit.some(
        (item) => item.action === (changedEpoch ? "failed" : "reconstructed"),
      ),
    ).toBe(true);
    expect(timeline.refetch).toHaveBeenCalledWith(
      expect.objectContaining({ direction: "before", cursor: { epoch: "original", seq: 2 } }),
    );
  },
);

test("a matched native failure reconstructs needs_user only once", async () => {
  const f = await taskFixture();
  const agent = f.handle(f.task.agentId!);
  vi.mocked(agent.refresh).mockResolvedValue({
    ...(await agent.refresh())!,
    agent: { ...(await agent.refresh())!.agent, status: "error" },
  });
  vi.mocked(agent.timeline.refetch).mockResolvedValue({
    ...(await agent.timeline.refetch()),
    epoch: "epoch",
    hasOlder: false,
    entries: [
      {
        provider: "codex",
        timestamp: f.service.stamp(),
        seqStart: 1,
        seqEnd: 1,
        sourceSeqRanges: [],
        collapsed: [],
        turnId: "failed",
        item: { type: "user_message", text: "Task", messageId: f.task.dispatch!.key },
      },
      {
        provider: "codex",
        timestamp: f.service.stamp(),
        seqStart: 2,
        seqEnd: 2,
        sourceSeqRanges: [],
        collapsed: [],
        turnId: "failed",
        item: { type: "error", message: "Provider failed" },
      },
    ],
  });
  await f.service.recover();
  await f.service.recover();
  const state = await f.service.snapshot();
  expect(state.tasks[0]).toMatchObject({ state: "needs_user", lastStopReason: "failed" });
  expect(state.recoveryAudit.filter((item) => item.action === "reconstructed")).toHaveLength(1);
  expect(state.signals[0].detail).toBe("Provider failed");
});

test("packing failure is durable and cannot switch main or create a successor", async () => {
  const f = await taskFixture();
  const state = await f.service.command({ type: "handoff.propose", reason: "Rotate" });
  vi.mocked(f.handle("main").timeline.refetch).mockRejectedValueOnce(new Error("History offline"));
  await expect(
    f.service.command({
      type: "handoff.confirm",
      handoffId: state.handoffs[0].id,
      confirmed: true,
    }),
  ).rejects.toThrow("History offline");
  const saved = await new CompanionService({ file: f.file, paseo: f.paseo }).snapshot();
  expect(saved.mainAgentId).toBe("main");
  expect(saved.handoffs[0]).toMatchObject({
    state: "failed",
    error: expect.stringContaining("History offline"),
  });
  expect(saved.handoffs[0].steps).toContainEqual(
    expect.objectContaining({ step: "package", ok: false }),
  );
  expect(f.create).toHaveBeenCalledTimes(1);
});

test("legacy prepared handoff ledger is reconstructed from the immutable package", async () => {
  const f = await taskFixture();
  const proposal = await f.service.command({ type: "handoff.propose", reason: "Rotate" });
  const id = proposal.handoffs[0].id;
  f.create.mockRejectedValueOnce(new Error("Create offline"));
  await expect(
    f.service.command({ type: "handoff.confirm", handoffId: id, confirmed: true }),
  ).rejects.toThrow();
  const prepared = (await f.service.snapshot()).handoffs[0];
  await f.service.command({
    type: "task.plan",
    title: "Added later",
    notes: "",
    doneWhen: ["Evidence"],
    inheritCwd: false,
  });
  await f.service.mutate((state) => {
    state.handoffs[0].items = [];
  });
  const state = await f.service.command({
    type: "handoff.confirm",
    handoffId: id,
    confirmed: true,
  });
  expect(state.handoffs[0].package).toEqual(prepared.package);
  expect(state.handoffs[0].toAgentId).toBe(prepared.toAgentId);
  expect(state.tasks[0].ownerAgentId).toBe(state.mainAgentId);
  expect(state.tasks[1].ownerAgentId).toBe("main");
  expect(state.handoffs[0].items.map((item) => item.id)).toEqual([f.task.id]);
});

test("retirement failure is audited and retry does not recreate or resend", async () => {
  const f = await taskFixture();
  const proposal = await f.service.command({ type: "handoff.propose", reason: "Rotate" });
  vi.mocked(f.handle("main").archive).mockRejectedValueOnce(new Error("Archive offline"));
  const state = await f.service.command({
    type: "handoff.confirm",
    handoffId: proposal.handoffs[0].id,
    confirmed: true,
  });
  expect(state.handoffs[0]).toMatchObject({
    state: "completed",
    retirement: "failed",
    briefing: { state: "enqueued" },
  });
  expect(state.recoveryAudit).toContainEqual(
    expect.objectContaining({ key: "retirement", action: "failed" }),
  );
  const sends = f.calls.length;
  await f.service.recover();
  expect((await f.service.snapshot()).handoffs[0].retirement).toBe("archived");
  expect(f.create).toHaveBeenCalledTimes(2);
  expect(f.calls).toHaveLength(sends);
});

test("retirement cannot cascade archive a transferred native child before reparenting", async () => {
  const f = await taskFixture();
  const child = f.handle(f.task.agentId!);
  const initial = (await child.refresh())!;
  child.setParent = vi.fn(async (parent) => {
    vi.mocked(child.refresh).mockResolvedValue({
      ...initial,
      agent: {
        ...initial.agent,
        labels: { [PARENT_AGENT_ID_LABEL]: typeof parent === "string" ? parent : parent!.agentId },
      },
    });
  });
  vi.mocked(child.setParent).mockRejectedValueOnce(new Error("Native reparent offline"));
  vi.mocked(child.refresh).mockResolvedValue({
    ...initial,
    agent: { ...initial.agent, labels: { [PARENT_AGENT_ID_LABEL]: "main" } },
  });
  const proposal = await f.service.command({ type: "handoff.propose", reason: "Rotate" });
  const state = await f.service.command({
    type: "handoff.confirm",
    handoffId: proposal.handoffs[0].id,
    confirmed: true,
  });
  expect(state.handoffs[0]).toMatchObject({
    state: "completed",
    retirement: "failed",
    briefing: { state: "enqueued" },
  });
  expect(f.handle("main").archive).not.toHaveBeenCalled();
  expect(state.recoveryAudit).toContainEqual(
    expect.objectContaining({ key: "retirement", detail: expect.stringContaining("reparent") }),
  );
  await f.service.recover();
  expect((await f.service.snapshot()).handoffs[0].retirement).toBe("archived");
  expect(child.setParent).toHaveBeenLastCalledWith(state.mainAgentId, { expectedParent: "main" });
  expect(f.handle("main").archive).toHaveBeenCalledWith({ requireNoChildren: true });
  expect(f.create).toHaveBeenCalledTimes(2);
});

test("interrupted briefing is retained rather than automatically resent on recovery", async () => {
  const f = await taskFixture();
  const proposal = await f.service.command({ type: "handoff.propose", reason: "Rotate" });
  const id = proposal.handoffs[0].id;
  const state = await f.service.command({
    type: "handoff.confirm",
    handoffId: id,
    confirmed: true,
  });
  await f.service.onTurn(
    state.mainAgentId!,
    "briefing",
    { kind: "canceled", reason: "User stopped" },
    id,
  );
  const sends = f.calls.length;
  await f.service.recover();
  expect((await f.service.snapshot()).handoffs[0].briefing).toMatchObject({
    state: "interrupted",
    error: "User stopped",
  });
  expect(f.calls).toHaveLength(sends);
});

test.each(["queued", "error", "former-main"])(
  "adoption preserves native %s state and lineage",
  async (kind) => {
    const f = await taskFixture();
    const id = kind === "former-main" ? "main" : "adopt";
    if (kind === "former-main") {
      await f.service.command({ type: "main.release", confirmed: true });
      await f.service.command({ type: "main.adopt", agentId: "new", name: "New" });
    }
    const agent = f.handle(id);
    if (kind === "error")
      vi.mocked(agent.refresh).mockResolvedValue({
        ...(await agent.refresh())!,
        agent: { ...(await agent.refresh())!.agent, status: "error" },
      });
    if (kind === "queued")
      vi.mocked(agent.queue.list).mockResolvedValue({
        held: true,
        items: [
          {
            id: "queued",
            seq: 1,
            text: "Work",
            enqueuedAt: f.service.stamp(),
            sender: { kind: "user" },
            held: true,
            state: "queued",
          },
        ],
      });
    const result = f.service.command({
      type: "task.adopt",
      agentId: id,
      title: "Adopt",
      notes: "",
      doneWhen: ["Evidence"],
      inheritCwd: false,
    });
    if (kind === "former-main") await expect(result).rejects.toThrow("主 Agent");
    else expect((await result).tasks[1].state).toBe(kind === "queued" ? "running" : "needs_user");
  },
);

test("old v1 persisted records acquire additive recovery defaults", async () => {
  const f = await taskFixture();
  const state = await f.service.command({ type: "handoff.propose", reason: "Rotate" });
  const { items, retirement, briefing, ...legacyHandoff } = state.handoffs[0];
  const { recoveryAudit, takeovers, ...legacyState } = state;
  expect(items).toEqual([]);
  expect(retirement).toBe("pending");
  expect(briefing.state).toBe("pending");
  expect(recoveryAudit).toEqual([]);
  expect(takeovers).toEqual([]);
  const parsed = companionStateSchema.parse({ ...legacyState, handoffs: [legacyHandoff] });
  expect(parsed.recoveryAudit).toEqual([]);
  expect(parsed.takeovers).toEqual([]);
  expect(parsed.handoffs[0]).toMatchObject({
    items: [],
    retirement: "pending",
    briefing: { state: "pending" },
  });
});

test("handoff file index is read-only, deduplicated and excludes runtime paths", async () => {
  const f = await fixture();
  const timeline = f.handle("main").timeline;
  const entry = {
    provider: "codex",
    timestamp: f.service.stamp(),
    seqStart: 1,
    seqEnd: 1,
    sourceSeqRanges: [],
    collapsed: [],
  };
  vi.mocked(timeline.refetch).mockResolvedValue({
    ...(await timeline.refetch()),
    entries: [
      {
        ...entry,
        item: {
          type: "user_message",
          text: "Read /workspace/project/a.ts and /workspace/project/a.ts, avoid /dev/null",
        },
      },
    ],
  });
  expect(await collectFileRefs(f.service, "main")).toEqual(["/workspace/project/a.ts"]);
});
