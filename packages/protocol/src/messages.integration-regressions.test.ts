import { describe, expect, test } from "vitest";
import { normalizeAgentModelCatalog, type AgentModelDefinition } from "./agent-types.js";
import {
  AgentSnapshotPayloadSchema,
  AgentStreamEventPayloadSchema,
  AgentTimelineListPromptsResponseMessageSchema,
  CreateAgentRequestMessageSchema,
  MutableDaemonConfigPatchSchema,
  MutableDaemonConfigSchema,
  HubRelationshipStatusSchema,
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
  ServerInfoStatusPayloadSchema,
  WSHelloMessageSchema,
} from "./messages.js";

describe("feature and upstream protocol integration", () => {
  test("retains feature creation context beside upstream creation metadata", () => {
    const request = {
      type: "create_agent_request",
      requestId: "create-1",
      config: { provider: "codex", cwd: "/repo", providerOptions: { fast: true } },
      assistantId: "assistant-1",
      teamId: "team-1",
      selectedMcpServerIds: ["mcp-1"],
      selectedSkillIds: ["skill-1"],
      internal: true,
      background: true,
      metadata: { integration: "both" },
      idempotencyKey: "creation-1",
    };
    expect(CreateAgentRequestMessageSchema.parse(request)).toMatchObject(request);
    expect(
      SessionInboundMessageSchema.parse({ ...request, type: "agent.create.request" }),
    ).toMatchObject({ ...request, type: "agent.create.request" });
  });

  test("retains turn changes and reasoning source beside provider metrics", () => {
    const event = {
      type: "turn_completed",
      provider: "codex",
      turnChanges: { repositories: [] },
      metrics: [{ label: "Elapsed", value: "3s", tone: "ok" }],
    };
    expect(AgentStreamEventPayloadSchema.parse(event)).toEqual(event);
    const reasoning = {
      type: "timeline",
      provider: "codex",
      item: { type: "reasoning", text: "thinking", source: "thinking" },
      turnMetrics: event.metrics,
    };
    expect(AgentStreamEventPayloadSchema.parse(reasoning)).toEqual(reasoning);
  });

  test("accepts owned observations without erasing legacy subscriptions", () => {
    for (const subscribe of [undefined, {}, { subscriptionId: "legacy-1" }]) {
      expect(
        SessionInboundMessageSchema.safeParse({
          type: "workspace.label.list.request",
          requestId: "labels-1",
          ...(subscribe ? { subscribe } : {}),
        }).success,
      ).toBe(true);
    }
    expect(
      SessionInboundMessageSchema.parse({
        type: "subscription.release.request",
        requestId: "release-1",
        subscriptionId: "owned-1",
      }),
    ).toMatchObject({ subscriptionId: "owned-1" });
  });

  test("keeps marketplace and runtime plugin list discriminators distinct", () => {
    for (const type of ["plugin.list.request", "plugin.runtime.list.request"]) {
      expect(SessionInboundMessageSchema.parse({ type, requestId: "list-1" }).type).toBe(type);
    }
    expect(
      SessionOutboundMessageSchema.parse({
        type: "plugin.runtime.list.response",
        payload: { requestId: "runtime-1", plugins: [] },
      }).type,
    ).toBe("plugin.runtime.list.response");
    for (const schema of [SessionInboundMessageSchema, SessionOutboundMessageSchema]) {
      const types = schema.options.map((option) => option.shape.type.value);
      expect(new Set(types).size).toBe(types.length);
    }
  });

  test("preserves legacy Hub scopes alongside current session permissions", () => {
    const status = {
      state: "connected",
      daemonId: "daemon-1",
      hubOrigin: "https://hub.example.com",
      connectedAt: "2026-12-05T00:00:00.000Z",
      lastError: null,
    };
    expect(
      HubRelationshipStatusSchema.parse({ ...status, scopes: ["legacy-scope"] }),
    ).toMatchObject({
      scopes: ["legacy-scope"],
    });
    expect(HubRelationshipStatusSchema.parse({ ...status, permissions: [] })).toMatchObject({
      permissions: [],
    });
  });

  test("retains wait state alongside controls, background work, metrics and metadata", () => {
    const snapshot = {
      id: "agent-1",
      provider: "codex",
      cwd: "/repo",
      model: null,
      createdAt: "2026-12-05T00:00:00.000Z",
      updatedAt: "2026-12-05T00:00:00.000Z",
      lastUserMessageAt: null,
      status: "idle",
      capabilities: {
        supportsStreaming: true,
        supportsSessionPersistence: true,
        supportsDynamicModes: true,
        supportsMcpServers: true,
        supportsReasoningStream: true,
        supportsToolInvocations: true,
        supportsRewindConversation: false,
        supportsRewindFiles: false,
        supportsRewindBoth: false,
      },
      currentModeId: null,
      availableModes: [],
      pendingPermissions: [],
      persistence: null,
      title: null,
      labels: {},
      waitState: { reason: "queue", since: "2026-12-05T00:00:00.000Z", detail: "Waiting" },
      options: { fast: true },
      features: [{ type: "toggle", id: "fast", label: "Fast", value: true }],
      controls: [{ type: "toggle", key: "fast", label: "Fast", defaultValue: false }],
      backgroundWork: { count: 2, runningCount: 1 },
      sessionMetrics: [{ label: "Cost", value: "$0.02" }],
      metadata: { integration: "both" },
      internal: true,
      background: true,
    };
    expect(AgentSnapshotPayloadSchema.parse(snapshot)).toEqual(snapshot);
  });

  test("retains prompt answer previews", () => {
    const response = {
      type: "agent.timeline.list_prompts.response",
      payload: {
        requestId: "prompts-1",
        agentId: "agent-1",
        epoch: "epoch-1",
        prompts: [{ seq: 1, timestamp: "now", preview: "Question", answerPreview: "Answer" }],
        error: null,
      },
    };
    expect(AgentTimelineListPromptsResponseMessageSchema.parse(response)).toEqual(response);
  });

  test("accepts current hello capabilities without removing feature client identity", () => {
    const hello = {
      type: "hello",
      clientId: "client-1",
      clientName: "Desktop",
      clientHostname: "workstation",
      clientType: "hub",
      protocolVersion: 1,
      sessionPermissions: [],
      auth: { kind: "password", password: "test-password" },
      capabilities: {
        owned_subscriptions: true,
        binary_chunking_v1: true,
        frame_codecs: ["json"],
      },
    };
    expect(WSHelloMessageSchema.parse(hello)).toEqual(hello);
  });

  test("preserves frame codec advertisement as an optional transport capability", () => {
    const info = {
      status: "server_info",
      serverId: "server-1",
      features: { frameCodecs: ["json"] },
    };
    expect(ServerInfoStatusPayloadSchema.parse(info)).toMatchObject(info);
    expect(
      ServerInfoStatusPayloadSchema.parse({ status: "server_info", serverId: "old-server" }),
    ).toMatchObject({ serverId: "old-server" });
  });

  test("deduplicates provider models by ID without changing unique catalogs", () => {
    const first: AgentModelDefinition = { id: "gpt", provider: "codex", label: "First" };
    const duplicate: AgentModelDefinition = { ...first, label: "Duplicate" };
    const unique = [first];
    expect(normalizeAgentModelCatalog(unique)).toBe(unique);
    expect(normalizeAgentModelCatalog([first, duplicate])).toEqual(unique);
  });

  test("retains relay endpoints and feature defaults alongside upstream config", () => {
    const config = MutableDaemonConfigSchema.parse({
      mcp: { injectIntoAgents: false },
      relay: {
        enabled: true,
        requireProtectedSecurity: true,
        endpoints: [{ endpoint: "relay.example.com:443", useTls: true }],
        pairingBaseUrls: ["https://app.example.com"],
      },
      tools: { enabled: true, groups: { schedules: false } },
    });
    expect(config).toMatchObject({
      relay: { enabled: true, requireProtectedSecurity: true, endpoints: [{ useTls: true }] },
      tools: { enabled: true, groups: { schedules: false } },
      clientAccess: { requireApproval: false },
      externalProxy: { enabled: false },
    });
    expect(
      MutableDaemonConfigPatchSchema.parse({
        metadataGeneration: { instructions: "Keep it brief." },
      }),
    ).toEqual({ metadataGeneration: { instructions: "Keep it brief." } });
  });
});
