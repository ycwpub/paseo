import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { createHostClient } from "@getpaseo/client/node";
import { createTestPaseoDaemon } from "../test-utils/paseo-daemon.js";

test("actual Assistant permission events mint original cards and durable submission approves the original file tool", async () => {
  const instance = await createTestPaseoDaemon();
  const client = createHostClient(`127.0.0.1:${instance.port}`, {
    clientId: "original-action",
    reconnect: { enabled: false },
  });
  const limited = createHostClient(`127.0.0.1:${instance.port}`, {
    clientId: "manage-without-workspace",
    sessionPermissions: ["daemon.read", "daemon.manage"],
    reconnect: { enabled: false },
  });
  const mutate = (operation: string, input: object) =>
    client.personaMutate("personal-experience", operation, input as never);
  try {
    await client.connect();
    const { assistant } = await client.createAssistant({
      name: "Original",
      prompt: "Original permissions",
    });
    const agent = await instance.daemon.agentManager.createAgent(
      { provider: "codex", cwd: instance.paseoHome, modeId: "ask", systemPrompt: assistant.prompt },
      undefined,
      { approveProjectResources: false, labels: { assistantId: assistant.id } },
    );
    await mutate("send", {
      assistantId: assistant.id,
      conversationId: agent.id,
      inputId: "original",
      text: 'Create a file named "permission.txt" with the content "protected"',
    });
    await expect
      .poll(() => instance.daemon.agentManager.getPendingPermissions(agent.id).length)
      .toBe(1);
    const cards = (await client.personaQuery("personal-experience", "listCards", {
      conversationId: agent.id,
    })) as { id: string }[];
    expect(cards).toHaveLength(1);
    const card = cards[0];
    expect(existsSync(join(instance.paseoHome, "permission.txt"))).toBe(false);
    const pending = instance.daemon.agentManager.getPendingPermissions(agent.id)[0]!;
    const decision = pending.actions?.find((a) => a.behavior === "allow")?.id ?? "allow";
    const submitted = (await mutate("submitCard", {
      cardId: card.id,
      expectedRevision: 1,
      clientSubmitId: "owner-review",
      values: { decision },
    })) as { id: string };
    const action = (await mutate("actions.register", {
      submissionId: submitted.id,
      clientActionId: "owner-review",
    })) as { id: string };
    await limited.connect();
    await expect(
      limited.personaMutate("personal-experience", "actions.deliver", { id: action.id }),
    ).rejects.toThrow("workspace authority");
    expect(existsSync(join(instance.paseoHome, "permission.txt"))).toBe(false);
    const db = new DatabaseSync(join(instance.paseoHome, "paseo.db"), { readOnly: true });
    try {
      expect(
        db.prepare("SELECT request FROM persona_original_actions WHERE card=?").get(card.id),
      ).toMatchObject({ request: pending.id });
    } finally {
      db.close();
    }
    expect(await mutate("actions.deliver", { id: action.id })).toMatchObject({ state: "sent" });
    expect(await mutate("actions.deliver", { id: action.id })).toMatchObject({
      state: "sent",
      attempts: 1,
    });
    await expect.poll(() => existsSync(join(instance.paseoHome, "permission.txt"))).toBe(true);
    expect(readFileSync(join(instance.paseoHome, "permission.txt"), "utf8")).toBe("protected");
    expect(instance.daemon.agentManager.getPendingPermissions(agent.id)).toHaveLength(0);
  } finally {
    await limited.close();
    await client.close();
    await instance.close();
  }
}, 60000);
