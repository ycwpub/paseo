import { afterEach, expect, test } from "vitest";
import { readFile, rm } from "node:fs/promises";
import pino from "pino";
import type { DaemonDatabase } from "../database/index.js";
import { PaseoMemoryStore } from "../memory/memory-store.js";
import { KnowledgeArchiveService } from "./archive-service.js";
import { access, fixture, ingestion } from "./test-support.js";

const homes: string[] = [];
const databases: DaemonDatabase[] = [];
afterEach(async () => {
  for (const db of databases.splice(0)) db.close();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});
const proposalInput = {
  sourceId: "source-1",
  entryId: "message-1",
  expectedRevision: 1,
  reviewId: "review-1",
  memory: {
    title: "Reviewed procedure",
    category: "procedure" as const,
    content: "Run focused tests before release",
    keywords: ["tests"],
  },
};
async function setup() {
  const f = await fixture();
  homes.push(f.home);
  databases.push(f.database);
  expect(f.service.learning, "reviewed learning API must exist").toBeDefined();
  const { createExistingMemoryAdapter } = await import("./archive-memory-adapter.js");
  let store = await PaseoMemoryStore.open({
    paseoHome: f.home,
    logger: pino({ level: "silent" }),
  });
  let verdict = "accepted";
  let fail = "";
  const memory = createExistingMemoryAdapter(async (owner) => {
    if (owner !== access.ownerId) throw new Error("wrong memory owner");
    return store;
  });
  const learning = {
    memory,
    evidence: {
      getReview: async (_access: typeof access, reviewId: string) => ({
        reviewId,
        taskId: "task-1",
        verdict,
        sourceId: "source-1",
        entryId: "message-1",
        entryRevision: 1,
      }),
    },
    fault: (phase: string) => {
      if (phase === fail) throw new Error(`failure:${phase}`);
    },
  };
  const service = new KnowledgeArchiveService({
    database: f.database,
    root: f.root,
    learning,
  });
  await service.ingest(access, ingestion);
  return {
    ...f,
    service,
    learning,
    memory,
    get store() {
      return store;
    },
    setVerdict: (v: string) => {
      verdict = v;
    },
    setFailure: (v: string) => {
      fail = v;
    },
    reopenMemory: async () => {
      store = await PaseoMemoryStore.open({
        paseoHome: f.home,
        logger: pino({ level: "silent" }),
      });
    },
  };
}

test("only accepted task review evidence proposes learning, with sealed dedup and audited decisions", async () => {
  const f = await setup();
  f.setVerdict("rejected");
  await expect(f.service.learning.propose(access, proposalInput)).rejects.toMatchObject({
    code: "conflict",
  });
  f.setVerdict("accepted");
  const proposal = await f.service.learning.propose(access, proposalInput);
  expect(proposal.status).toBe("pending");
  expect((await f.store.getState()).details).toEqual([]);
  expect((await f.service.learning.propose(access, proposalInput)).id).toBe(proposal.id);
  await expect(
    f.service.learning.propose(access, {
      ...proposalInput,
      memory: { ...proposalInput.memory, content: "Changed" },
    }),
  ).rejects.toMatchObject({ code: "conflict" });
  await expect(
    f.service.learning.decide(
      { ...access, ownerId: "other" },
      {
        proposalId: proposal.id,
        expectedRevision: proposal.revision,
        decision: "accept",
        reason: "reviewed",
      },
    ),
  ).rejects.toMatchObject({ code: "forbidden" });
  const request = {
    proposalId: proposal.id,
    expectedRevision: proposal.revision,
    decision: "accept" as const,
    reason: "reviewed",
  };
  const accepted = await f.service.learning.decide(access, request);
  expect(accepted.status).toBe("accepted");
  const state = await f.store.getState();
  expect(state.details).toHaveLength(1);
  expect(state.details[0]?.content).toBe(proposalInput.memory.content);
  expect(await readFile(state.details[0]!.path, "utf8")).toContain(proposalInput.memory.content);
  expect((await f.service.learning.decide(access, request)).id).toBe(proposal.id);
  expect((await f.store.getState()).details).toHaveLength(1);
  f.service.learning.get(access, proposal.id);
  expect(
    f.service.learning.audit(access, { proposalId: proposal.id }).map((a) => a.action),
  ).toEqual(expect.arrayContaining(["proposed", "accept-intent", "accepted", "read"]));
  await expect(
    f.service.learning.decide(access, { ...request, decision: "reject" }),
  ).rejects.toMatchObject({ code: "conflict" });
});

test("reject writes no memory; revoke removes only its dedicated accepted contribution", async () => {
  const f = await setup();
  await f.store.update({
    createDetails: [{ title: "Unrelated", category: "fact", content: "Preserve me" }],
  });
  const proposal = await f.service.learning.propose(access, proposalInput);
  const rejected = await f.service.learning.decide(access, {
    proposalId: proposal.id,
    expectedRevision: proposal.revision,
    decision: "reject",
    reason: "not useful",
  });
  expect(rejected.status).toBe("rejected");
  expect((await f.store.getState()).details).toHaveLength(1);
  const second = await f.service.learning.propose(access, {
    ...proposalInput,
    reviewId: "review-2",
  });
  const accepted = await f.service.learning.decide(access, {
    proposalId: second.id,
    expectedRevision: second.revision,
    decision: "accept",
    reason: "useful",
  });
  const revoked = await f.service.learning.decide(access, {
    proposalId: accepted.id,
    expectedRevision: accepted.revision,
    decision: "revoke",
    reason: "withdrawn",
  });
  expect(revoked.status).toBe("revoked");
  expect((await f.store.getState()).details.map((d) => d.title)).toEqual(["Unrelated"]);
});

test.each(["after-memory-apply", "after-memory-revoke"] as const)(
  "recovers %s across physical memory and SQLite reopen without duplicate effects",
  async (phase) => {
    const f = await setup();
    const proposal = await f.service.learning.propose(access, proposalInput);
    f.setFailure(phase);
    if (phase === "after-memory-apply") {
      await expect(
        f.service.learning.decide(access, {
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
          decision: "accept",
          reason: "yes",
        }),
      ).rejects.toThrow(`failure:${phase}`);
    } else {
      const accepted = await f.service.learning.decide(access, {
        proposalId: proposal.id,
        expectedRevision: proposal.revision,
        decision: "accept",
        reason: "yes",
      });
      await expect(
        f.service.learning.decide(access, {
          proposalId: proposal.id,
          expectedRevision: accepted.revision,
          decision: "revoke",
          reason: "undo",
        }),
      ).rejects.toThrow(`failure:${phase}`);
    }
    f.setFailure("");
    f.database.close();
    databases.splice(databases.indexOf(f.database), 1);
    await f.reopenMemory();
    const db = f.openDatabase();
    databases.push(db);
    const reopened = new KnowledgeArchiveService({
      database: db,
      root: f.root,
      learning: f.learning,
    });
    await reopened.recover();
    expect(reopened.learning.get(access, proposal.id).status).toBe(
      phase === "after-memory-apply" ? "accepted" : "revoked",
    );
    expect((await f.store.getState()).details).toHaveLength(phase === "after-memory-apply" ? 1 : 0);
  },
);

test("SQLite acceptance completion failure leaves a durable intent and retries safely", async () => {
  const f = await setup();
  const p = await f.service.learning.propose(access, proposalInput);
  f.database.write((sql) =>
    sql.exec(
      "CREATE TRIGGER fail_learning BEFORE UPDATE ON knowledge_archive_learning WHEN NEW.status = 'accepted' BEGIN SELECT RAISE(ABORT, 'accept commit failed'); END",
    ),
  );
  const decision = {
    proposalId: p.id,
    expectedRevision: p.revision,
    decision: "accept" as const,
    reason: "yes",
  };
  await expect(f.service.learning.decide(access, decision)).rejects.toThrow("accept commit failed");
  expect(f.service.learning.get(access, p.id).status).toBe("applying");
  f.database.write((sql) => sql.exec("DROP TRIGGER fail_learning"));
  await f.service.learning.decide(access, decision);
  expect((await f.store.getState()).details).toHaveLength(1);
});

test("forget scrubs proposal text and retries memory removal without deleting unrelated memory", async () => {
  const f = await setup();
  await f.store.update({
    createDetails: [{ title: "Unrelated", category: "fact", content: "Keep" }],
  });
  const p = await f.service.learning.propose(access, proposalInput);
  await f.service.learning.decide(access, {
    proposalId: p.id,
    expectedRevision: p.revision,
    decision: "accept",
    reason: "yes",
  });
  f.setFailure("after-memory-revoke");
  await expect(f.service.forgetSource(access, "source-1")).rejects.toThrow(
    "failure:after-memory-revoke",
  );
  expect(
    f.database
      .read((sql) => sql.all<{ payload: string }>("SELECT payload FROM knowledge_archive_learning"))
      .some((row) => row.payload.includes(proposalInput.memory.content)),
  ).toBe(false);
  f.setFailure("");
  await f.service.recover();
  expect((await f.store.getState()).details.map((d) => d.title)).toEqual(["Unrelated"]);
  expect(f.service.learning.get(access, p.id).status).toBe("forgotten");
});

test("revoke refuses to delete human-edited memory and scoped proposals stay isolated", async () => {
  const f = await setup();
  const p = await f.service.learning.propose(access, proposalInput);
  const accepted = await f.service.learning.decide(access, {
    proposalId: p.id,
    expectedRevision: p.revision,
    decision: "accept",
    reason: "yes",
  });
  const detail = (await f.store.getState()).details[0]!;
  await f.store.update({
    detailEdits: [{ id: detail.id, content: "Human correction", status: "active" }],
  });
  await expect(
    f.service.learning.decide(access, {
      proposalId: p.id,
      expectedRevision: accepted.revision,
      decision: "revoke",
      reason: "undo",
    }),
  ).rejects.toMatchObject({ code: "conflict" });
  expect((await f.store.getState()).details[0]?.content).toBe("Human correction");
  expect(f.service.learning.list({ ...access, ownerId: "other" }, {}).items).toEqual([]);
  await f.service.registerSource({
    id: "project",
    ownerId: access.ownerId,
    scope: { type: "project", id: "project-actual" },
    enabled: true,
  });
  await f.service.ingest(access, { ...ingestion, sourceId: "project" });
  await expect(
    f.service.learning.propose(
      { ...access, projectIds: [] },
      { ...proposalInput, sourceId: "project" },
    ),
  ).rejects.toMatchObject({ code: "forbidden" });
});

test("review and memory preparation races cannot accept a newer archive revision", async () => {
  const f = await setup();
  const proposal = await f.service.learning.propose(access, proposalInput);
  const service = new KnowledgeArchiveService({
    database: f.database,
    root: f.root,
    learning: {
      ...f.learning,
      memory: {
        ...f.memory,
        prepare: async (p) => {
          const plan = await f.memory.prepare(p);
          f.database.write((sql) =>
            sql.run("UPDATE knowledge_archive_records SET revision = revision + 1"),
          );
          return plan;
        },
      },
    },
  });
  await expect(
    service.learning.decide(access, {
      proposalId: proposal.id,
      expectedRevision: 1,
      decision: "accept",
      reason: "reviewed",
    }),
  ).rejects.toMatchObject({ code: "conflict" });
  expect(service.learning.get(access, proposal.id).status).toBe("pending");
  expect((await f.store.getState()).details).toEqual([]);
});

test("proposal publication rechecks the entry after asynchronous review lookup", async () => {
  const f = await setup();
  const evidence = f.learning.evidence.getReview;
  f.learning.evidence.getReview = async (context, id) => {
    const review = await evidence(context, id);
    f.database.write((sql) =>
      sql.run("UPDATE knowledge_archive_records SET revision = revision + 1"),
    );
    return review;
  };
  await expect(f.service.learning.propose(access, proposalInput)).rejects.toMatchObject({
    code: "conflict",
  });
  expect(f.service.learning.list(access).items).toEqual([]);
});

test("disabled sources pause interrupted acceptance until enabled again", async () => {
  const f = await setup();
  const p = await f.service.learning.propose(access, proposalInput);
  f.setFailure("after-memory-apply");
  await expect(
    f.service.learning.decide(access, {
      proposalId: p.id,
      expectedRevision: 1,
      decision: "accept",
      reason: "yes",
    }),
  ).rejects.toThrow("failure:after-memory-apply");
  f.setFailure("");
  await f.service.setSourceEnabled(access, {
    sourceId: "source-1",
    expectedRevision: 2,
    enabled: false,
  });
  await expect(f.service.recover()).rejects.toMatchObject({ code: "disabled" });
  expect(f.service.learning.get(access, p.id).status).toBe("applying");
  await f.service.setSourceEnabled(access, {
    sourceId: "source-1",
    expectedRevision: 3,
    enabled: true,
  });
  await f.service.recover();
  expect(f.service.learning.get(access, p.id).status).toBe("accepted");
  expect((await f.store.getState()).details).toHaveLength(1);
});

test("project and assistant contributions use existing memory scopes and isolate reads and audit", async () => {
  const f = await setup();
  for (const scope of [
    { type: "project", id: "project-actual" },
    { type: "assistant", id: "assistant-1" },
  ] as const) {
    await f.service.registerSource({
      id: scope.id,
      ownerId: access.ownerId,
      scope,
      enabled: true,
    });
    await f.service.ingest(access, { ...ingestion, sourceId: scope.id });
  }
  f.learning.evidence.getReview = async (_access, reviewId) => ({
    reviewId,
    taskId: "task-1",
    verdict: "accepted",
    sourceId: reviewId,
    entryId: "message-1",
    entryRevision: 1,
  });
  for (const id of ["project-actual", "assistant-1"]) {
    const p = await f.service.learning.propose(access, {
      ...proposalInput,
      sourceId: id,
      reviewId: id,
    });
    await f.service.learning.decide(access, {
      proposalId: p.id,
      expectedRevision: 1,
      decision: "accept",
      reason: "reviewed",
    });
    expect(() =>
      f.service.learning.get({ ...access, projectIds: [], assistantIds: [] }, p.id),
    ).toThrow("not authorized");
    expect(() =>
      f.service.learning.audit({ ...access, ownerId: "other" }, { proposalId: p.id }),
    ).toThrow("not authorized");
  }
  expect(f.service.learning.list({ ...access, projectIds: [], assistantIds: [] }).items).toEqual(
    [],
  );
  expect((await f.store.getState()).details.map((d) => d.scopes?.[0]?.type).sort()).toEqual([
    "assistant",
    "project",
  ]);
});

test("an active memory user change blocks even a project-scoped pending plan", async () => {
  const f = await setup();
  const { createExistingMemoryAdapter } = await import("./archive-memory-adapter.js");
  let changed = false;
  const adapter = createExistingMemoryAdapter(async () => ({
    getState: async () => {
      const state = await f.store.getState();
      return changed ? { ...state, activeUserId: "changed-user" } : state;
    },
    update: (input) => f.store.update(input),
  }));
  const proposal = {
    ...(await f.service.learning.propose(access, proposalInput)),
    scope: { type: "project" as const, id: "project-actual" },
  };
  const plan = await adapter.prepare(proposal);
  changed = true;
  await expect(adapter.apply(proposal, plan)).rejects.toMatchObject({
    code: "forbidden",
  });
  expect((await f.store.getState()).details).toEqual([]);
});

test("interrupted acceptance remembers its external receipt and refuses a removed marker", async () => {
  const f = await setup();
  const p = await f.service.learning.propose(access, proposalInput);
  f.setFailure("after-memory-apply");
  await expect(
    f.service.learning.decide(access, {
      proposalId: p.id,
      expectedRevision: 1,
      decision: "accept",
      reason: "yes",
    }),
  ).rejects.toThrow("failure:after-memory-apply");
  const detail = (await f.store.getState()).details[0]!;
  await f.store.update({
    detailEdits: [
      {
        id: detail.id,
        title: "Human memory",
        content: "Human correction",
        keywords: [],
        status: "active",
      },
    ],
  });
  f.setFailure("");
  await expect(f.service.recover()).rejects.toMatchObject({ code: "conflict" });
  expect((await f.store.getState()).details.map((d) => d.title)).toEqual(["Human memory"]);
  expect(f.service.learning.get(access, p.id).status).toBe("applying");
});

test("a human-edited contribution does not block cleanup of other source contributions", async () => {
  const f = await setup();
  const proposals = [];
  for (const reviewId of ["review-a", "review-b"]) {
    const p = await f.service.learning.propose(access, {
      ...proposalInput,
      reviewId,
    });
    proposals.push(
      await f.service.learning.decide(access, {
        proposalId: p.id,
        expectedRevision: 1,
        decision: "accept",
        reason: "yes",
      }),
    );
  }
  proposals.sort((a, b) => a.id.localeCompare(b.id));
  const first = proposals[0]!;
  const second = proposals[1]!;
  const detail = (await f.store.getState()).details.find((d) =>
    d.keywords.includes(`learning-${first.id}`),
  )!;
  await f.store.update({
    detailEdits: [{ id: detail.id, content: "Human correction", status: "active" }],
  });
  await expect(f.service.forgetSource(access, "source-1")).rejects.toMatchObject({
    code: "conflict",
  });
  expect(f.service.learning.get(access, first.id).status).toBe("forgetting");
  expect(f.service.learning.get(access, second.id).status).toBe("forgotten");
  expect((await f.store.getState()).details.map((d) => d.content)).toEqual(["Human correction"]);
});
