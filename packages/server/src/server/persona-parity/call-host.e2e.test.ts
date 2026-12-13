import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createHostClient } from "@getpaseo/client/node";
import type { PersonaModule } from "@getpaseo/protocol/persona-rpc";
import { createTestPaseoDaemon } from "../test-utils/paseo-daemon.js";

test("native enrolled call signals use the original Assistant and authenticated RPC callbacks, never owner-supplied pickup", async () => {
  const instance = await createTestPaseoDaemon();
  const client = createHostClient(`127.0.0.1:${instance.port}`, {
    clientId: "native-calls",
    reconnect: { enabled: false },
  });
  const mutate = (module: PersonaModule, operation: string, input: object) =>
    client.personaMutate(module, operation, input as never);
  try {
    await client.connect();
    const { assistant } = await client.createAssistant({ name: "Original", prompt: "Original" });
    const agent = await instance.daemon.agentManager.createAgent(
      { provider: "codex", cwd: instance.paseoHome, modeId: "ask", systemPrompt: assistant.prompt },
      undefined,
      { approveProjectResources: false, labels: { assistantId: assistant.id } },
    );
    const pair = (await mutate("native-host", "enroll", {
      name: "Phone",
      platform: "ios",
      role: "device",
    })) as { pairId: string; nonce: string };
    await mutate("native-host", "approve", { ...pair, role: "device", allow: true });
    const { nativeToken } = (await mutate("native-host", "redeem", pair)) as {
      nativeToken: string;
    };
    await mutate("native-host", "calls.register", {
      nativeToken,
      ringing: true,
      voice: true,
      notifications: true,
    });
    await mutate("personal-media", "rules.create", {
      id: "rule",
      enabled: true,
      timezone: "UTC",
      minSeverity: 1,
      maxAttempts: 2,
      dailyLimit: 10,
      spacingMs: 1000,
    });
    await mutate("personal-media", "calls.create", {
      id: "call",
      ruleId: "rule",
      title: "Matter",
      severity: 2,
      key: "call",
    });
    await mutate("personal-media", "calls.bind", { id: "call", conversationId: agent.id });
    const dispatched = mutate("personal-media", "calls.dispatch", { id: "call" });
    const signals = async () =>
      (await client.personaQuery("native-host", "calls.signals", { nativeToken })) as {
        id: string;
        kind: string;
        conversationId: string;
      }[];
    await expect.poll(async () => (await signals()).some((s) => s.kind === "ring")).toBe(true);
    const ring = (await signals()).find((s) => s.kind === "ring")!;
    expect(ring.conversationId).toBe(agent.id);
    const respond = (signalId: string, event: string) =>
      mutate("native-host", "calls.respond", { nativeToken, signalId, eventId: event, event });
    await respond(ring.id, "ringing");
    expect(await dispatched).toMatchObject({ state: "ringing" });
    await expect(
      mutate("personal-media", "calls.pickup", {
        id: "call",
        expectedRevision: 3,
        deviceId: "fabricated",
      }),
    ).rejects.toThrow("enrolled device callback");
    await expect(
      mutate("native-host", "calls.respond", {
        nativeToken: "x".repeat(64),
        signalId: ring.id,
        eventId: "forged",
        event: "answered",
      }),
    ).rejects.toThrow();
    await respond(ring.id, "answered");
    const voice = (await signals()).find((s) => s.kind === "voice.start")!;
    expect(voice.conversationId).toBe(agent.id);
    expect(await client.personaQuery("personal-media", "calls.get", { id: "call" })).toMatchObject({
      state: "ringing",
    });
    await respond(voice.id, "voice.ready");
    expect(
      await client.personaQuery("personal-media", "calls.state", { id: "call" }),
    ).toMatchObject({ state: "connected" });
    await respond(voice.id, "ended");
    expect(await client.personaQuery("personal-media", "calls.get", { id: "call" })).toMatchObject({
      state: "completed",
    });
    const db = new DatabaseSync(join(instance.paseoHome, "paseo.db"), { readOnly: true });
    try {
      expect(db.prepare("SELECT role FROM persona_native_pairs").get()).toMatchObject({
        role: "device",
      });
      expect(
        db.prepare("SELECT state FROM persona_call_callbacks WHERE event_id='voice.ready'").get(),
      ).toMatchObject({ state: "completed" });
    } finally {
      db.close();
    }
  } finally {
    await client.close();
    await instance.close();
  }
}, 60000);
