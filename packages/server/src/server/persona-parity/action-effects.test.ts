import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import { openDaemonDatabase } from "../database/index.js";
import {
  PersonalExperienceService,
  ExperienceActionService,
} from "../personal-experience/index.js";
import { personaParitySchemas } from "./runtime.js";
import { OriginalExperienceActions } from "./action-effects.js";

test("original pending permissions produce durable cards, never trust caller-created cards", async () => {
  const root = mkdtempSync(join(tmpdir(), "persona-actions-"));
  const open = () =>
    openDaemonDatabase({
      path: join(root, "paseo.db"),
      modules: personaParitySchemas,
      logger: pino({ level: "silent" }),
    });
  let database = open();
  let experience = new PersonalExperienceService(database, { mode: "live" });
  const principal = {
    ownerId: "owner",
    scopes: ["experience:read", "experience:write", "experience:send"],
  };
  let allowed = true;
  let pending = [
    {
      id: "permission",
      provider: "codex",
      kind: "tool",
      name: "write_file",
      input: { path: "original" },
      actions: [
        { id: "yes", label: "Allow", behavior: "allow" },
        { id: "no", label: "Deny", behavior: "deny" },
      ],
    },
  ];
  const responses: unknown[] = [];
  let listener: (event: unknown) => void = () => {};
  const manager = {
    listAgents: () => [{ id: "conversation", labels: { assistantId: "assistant" } }],
    getAgent: () => ({ id: "conversation", labels: { assistantId: "assistant" } }),
    getPendingPermissions: () => pending,
    subscribe: (next: typeof listener) => {
      listener = next;
      return () => {
        listener = () => {};
      };
    },
    respondToPermission: async (...args: unknown[]) => {
      responses.push(args);
      pending = [];
    },
  };
  const options = () => ({
    database,
    experience,
    manager: manager as never,
    assistants: { get: () => ({ id: "assistant" }) } as never,
    allows: () => allowed,
  });
  let producer = new OriginalExperienceActions(options());
  try {
    producer.start();
    const cards = experience.listCards(principal, "conversation");
    expect(cards).toHaveLength(1);
    producer.close();
    database.close();
    database = open();
    experience = new PersonalExperienceService(database, { mode: "live" });
    producer = new OriginalExperienceActions(options());
    producer.start();
    expect(experience.listCards(principal, "conversation")).toHaveLength(1);
    const actions = new ExperienceActionService(database, producer);
    const fabricated = experience.createCard(principal, {
      conversationId: "conversation",
      title: "fake",
      kind: "form",
      fields: [{ id: "decision", label: "Decision", kind: "choice", options: ["yes"] }],
      values: {},
    });
    const fakeSubmit = experience.submitCard(principal, {
      cardId: fabricated.id,
      expectedRevision: 1,
      clientSubmitId: "fake",
      values: { decision: "yes" },
    });
    expect(() =>
      actions.register(principal, { submissionId: fakeSubmit.id, clientActionId: "fake" }),
    ).toThrow("UNTRUSTED_SOURCE");
    const submission = experience.submitCard(principal, {
      cardId: cards[0]!.id,
      expectedRevision: 1,
      clientSubmitId: "real",
      values: { decision: "yes" },
    });
    expect(database.read((sql) => sql.all("SELECT * FROM persona_original_actions"))).toHaveLength(
      1,
    );
    expect(experience.listCards(principal, "conversation")[0]!.revision).toBe(2);
    expect(producer.source(principal, submission)).toBeDefined();
    const action = actions.register(principal, {
      submissionId: submission.id,
      clientActionId: "real",
    });
    allowed = false;
    await expect(actions.deliver(principal, action.id)).rejects.toThrow("FORBIDDEN");
    allowed = true;
    expect(await actions.deliver(principal, action.id)).toMatchObject({ state: "sent" });
    expect(await actions.deliver(principal, action.id)).toMatchObject({
      state: "sent",
      attempts: 1,
    });
    expect(responses).toEqual([
      ["conversation", "permission", { behavior: "allow", selectedActionId: "yes" }],
    ]);
    expect(producer.source(principal, submission)).toBeUndefined();
    pending = [
      {
        id: "changed",
        provider: "codex",
        kind: "tool",
        name: "write_file",
        input: { path: "original" },
        actions: [{ id: "yes", label: "Allow", behavior: "allow" }],
      },
    ];
    listener({
      type: "agent_stream",
      agentId: "conversation",
      event: { type: "permission_requested", request: pending[0] },
    });
    const changed = experience
      .listCards(principal, "conversation")
      .find((c) => c.id !== cards[0]!.id && c.id !== fabricated.id)!;
    const next = experience.submitCard(principal, {
      cardId: changed.id,
      expectedRevision: 1,
      clientSubmitId: "change",
      values: { decision: "yes" },
    });
    pending[0]!.input.path = "different";
    expect(() =>
      actions.register(principal, { submissionId: next.id, clientActionId: "change" }),
    ).toThrow("UNTRUSTED_SOURCE");
    pending[0]!.input.path = "original";
    database.write((sql) =>
      sql.run("UPDATE persona_original_actions SET expires=0 WHERE card=?", changed.id),
    );
    expect(() =>
      actions.register(principal, { submissionId: next.id, clientActionId: "expire" }),
    ).toThrow("UNTRUSTED_SOURCE");
    expect(responses).toHaveLength(1);
  } finally {
    producer.close();
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});
