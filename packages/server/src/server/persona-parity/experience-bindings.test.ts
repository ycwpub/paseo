import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, test, vi } from "vitest";
import { openDaemonDatabase } from "../database/index.js";
import { PersonaParityRuntime, personaParitySchemas } from "./runtime.js";
import { existingExperienceShares } from "./experience-effects.js";
import { originalChannelPermissions } from "./original-permissions.js";
import { refreshedAssistantShareHandler } from "./share-http.js";

test("Assistant share snapshots come from saved original rows and reject revision drift", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "persona-experience-binding-"));
  const database = openDaemonDatabase({
    path: path.join(root, "paseo.db"),
    modules: personaParitySchemas,
    logger: pino({ level: "silent" }),
  });
  let agent = {
    id: "conversation",
    labels: { assistantId: "assistant" },
    updatedAt: new Date(1000),
    config: { title: "Original" },
  };
  let live = true;
  const manager = {
    getAgent: () => agent,
    getTimelineRowsForShare: vi.fn(async () => [
      { seq: 1, item: { type: "assistant_message", text: "Saved answer" } },
      { seq: 2, item: { type: "tool_call", text: "private tool" } },
    ]),
  };
  const binding = existingExperienceShares({
    manager: manager as never,
    assistants: { get: () => ({ id: "assistant" }) } as never,
    allows: () => live,
  });
  const runtime = new PersonaParityRuntime({ database, root, assistantShares: binding });
  const call = (operation: string, input: Record<string, unknown>, mutate = false) =>
    runtime.dispatch(
      {
        type: mutate ? "persona.mutate.request" : "persona.query.request",
        payload: { requestId: "share", module: "personal-experience", operation, input },
      },
      { principalId: "owner", allows: () => live },
    );
  try {
    const snapshot = await call("shares.source", { conversationId: "conversation" });
    expect(snapshot.payload.result).toMatchObject({
      title: "Original",
      replies: [{ role: "assistant", text: "Saved answer" }],
    });
    const version = (snapshot.payload.result as { version: string }).version;
    const created = await call(
      "shares.create",
      {
        kind: "conversation",
        conversationId: "conversation",
        expectedSourceVersion: version,
        expiresAt: Date.now() + 60000,
      },
      true,
    );
    expect(created.payload.error).toBeUndefined();
    const token = (created.payload.result as { token: string }).token;
    expect(runtime.assistantShares!.read(token).replies).toHaveLength(1);
    const http = refreshedAssistantShareHandler(runtime, { origin: "https://fixture.example" });
    const request = () =>
      new Request("https://fixture.example/persona-shares/view", {
        headers: { authorization: `Bearer ${token}` },
      });
    expect((await http(new Request("https://other.example/persona-shares/view")))?.status).toBe(
      403,
    );
    const response = await http(request());
    expect(response?.status).toBe(200);
    expect(response?.headers.get("cache-control")).toBe("no-store");
    expect(await response?.json()).toMatchObject({ replies: [{ text: "Saved answer" }] });
    agent = { ...agent, updatedAt: new Date(2000) };
    expect(() => runtime.assistantShares!.read(token)).toThrow(/SOURCE_CHANGED|NOT_FOUND/);
    expect((await http(request()))?.status).toBe(410);
    live = false;
    expect(
      binding.source({ ownerId: "owner", scopes: ["experience:share"] }, "conversation"),
    ).toBeUndefined();
  } finally {
    await runtime.close();
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("channel permission cache rejects stale pending grants and mutable original inputs", async () => {
  vi.useFakeTimers();
  let listener: (event: unknown) => void = () => {};
  const manager = {
    getAgent: () => ({ labels: {}, owner: undefined }),
    subscribe: (callback: typeof listener) => {
      listener = callback;
      return () => {};
    },
  };
  const permissions = originalChannelPermissions(manager as never);
  const input = {
    actionId: "action",
    ownerId: "owner",
    scopeId: "personal:owner",
    account: "app",
    credentialRef: "daemon",
    actorId: "actor",
    senderId: "sender",
    kind: "reply",
    source: { kind: "lark", account: "app", item: "item" },
    version: "1",
    body: "approved",
  };
  const emit = (event: unknown) => listener({ type: "agent_stream", agentId: "original", event });
  try {
    emit({
      type: "permission_requested",
      request: { id: "expired", kind: "tool", name: "persona.channel.deliver", input },
    });
    vi.advanceTimersByTime(300001);
    emit({ type: "permission_resolved", requestId: "expired", resolution: { behavior: "allow" } });
    expect(await permissions.resolve("expired")).toBeNull();
    emit({
      type: "permission_requested",
      request: { id: "valid", kind: "tool", name: "persona.channel.deliver", input },
    });
    input.body = "changed outside grant";
    emit({ type: "permission_resolved", requestId: "valid", resolution: { behavior: "allow" } });
    expect(await permissions.resolve("valid")).toMatchObject({ body: "approved" });
  } finally {
    permissions.close();
    vi.useRealTimers();
  }
});
