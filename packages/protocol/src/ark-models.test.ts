import { describe, expect, it } from "vitest";
import {
  ArkAgentSchema,
  WireApiSchema,
  ArkConnectionInputSchema,
  ArkConnectionSchema,
  ArkConnectionOperationSchema,
  ArkConnectionDiagnosticSchema,
  ArkConnectionResultSchema,
  ArkConnectionsSchema,
  ArkConnectionsPatchSchema,
} from "./ark-models.js";

const input = { endpoint: "ep-model-1", api_key: "ARK_API_KEY", agents: ["codex"] };

describe("Ark connections", () => {
  it("requires saved record keys to match connection ids", () => {
    const connection = ArkConnectionSchema.parse({ ...input, id: "ark-model-1" });
    expect(ArkConnectionsSchema.parse({ "ark-model-1": connection })).toEqual({
      "ark-model-1": connection,
    });
    const mismatch = ArkConnectionsSchema.safeParse({ "ark-other": connection });
    expect(mismatch.success).toBe(false);
    if (!mismatch.success) expect(mismatch.error.issues[0]?.path).toEqual(["ark-other", "id"]);
  });

  it("preserves partial patches and full connections with matching ids", () => {
    const connection = ArkConnectionSchema.parse({ ...input, id: "ark-model-1" });
    const patch = { "ark-model-1": connection, "ark-other": { name: "New name" } };
    expect(ArkConnectionsPatchSchema.parse(patch)).toEqual(patch);
    expect(ArkConnectionsPatchSchema.parse({ "ark-model-1": { id: "ark-model-1" } })).toEqual({
      "ark-model-1": { id: "ark-model-1" },
    });
  });

  it("rejects patch ids that do not match their record keys", () => {
    const mismatch = ArkConnectionsPatchSchema.safeParse({ "ark-a": { id: "ark-b" } });
    expect(mismatch.success).toBe(false);
    if (!mismatch.success) expect(mismatch.error.issues[0]?.path).toEqual(["ark-a", "id"]);
  });

  it("supplies conservative defaults without inventing a saved id", () => {
    expect(ArkConnectionInputSchema.parse(input)).toEqual({
      ...input,
      base_url: "https://ark-cn-beijing.bytedance.net/api/v3",
      wire_api: "responses",
      addTerminal: false,
    });
    expect(ArkConnectionSchema.safeParse(input).success).toBe(false);
    expect(ArkConnectionSchema.parse({ ...input, id: "ark-model-1" }).id).toBe("ark-model-1");
  });

  it.each(["sk-secret", "Bearer token", "${ARK_API_KEY}", "1KEY", "", " KEY", "KEY\n"])(
    "rejects non-environment credential reference %j",
    (api_key) => {
      expect(ArkConnectionInputSchema.safeParse({ ...input, api_key }).success).toBe(false);
    },
  );

  it.each([
    "ftp://example.com",
    "not a URL",
    "https://user:secret@example.com/api",
    "https://example.com/api?key=secret",
    "https://example.com/api#secret",
    " https://example.com",
    "https://",
  ])("rejects unsafe base URL %j", (base_url) => {
    expect(ArkConnectionInputSchema.safeParse({ ...input, base_url }).success).toBe(false);
  });

  it.each([
    "/responses",
    "/chat/completions",
    "/messages",
    "/api/v3/responses",
    "/api/v3/chat/completions",
    "/api/v3/messages",
    "/api/v3/responses/",
    "/api/v3/chat/completions/",
    "/api/v3/messages/",
  ])("rejects complete request path %j as a base URL", (path) => {
    expect(
      ArkConnectionInputSchema.safeParse({ ...input, base_url: `https://example.com${path}` })
        .success,
    ).toBe(false);
  });

  it.each([
    "https://example.com/api/v3",
    "http://localhost:8080/v3/",
    "http://[::1]:8080/v3",
    "https://example.com/responses/v3",
    "https://example.com/chat/completions-proxy",
    "https://example.com/messages-proxy",
  ])("accepts HTTP base URL %j", (base_url) => {
    expect(ArkConnectionInputSchema.parse({ ...input, base_url }).base_url).toBe(base_url);
  });

  it("accepts all supported agents, APIs and typed metadata", () => {
    const agents = ["codex", "claude", "traecli", "opencode"];
    for (const agent of agents) expect(ArkAgentSchema.parse(agent)).toBe(agent);
    for (const wire_api of ["responses", "chat_completions", "messages"])
      expect(WireApiSchema.parse(wire_api)).toBe(wire_api);
    const metadata = {
      model: "doubao",
      contextWindow: 128000,
      source: "manual",
      inputModalities: ["text", "image"],
      reasoningEfforts: ["low", "high"],
    };
    expect(
      ArkConnectionInputSchema.parse({
        ...input,
        agents,
        metadata,
        contextWindow: 128000,
        name: "Doubao",
        addTerminal: true,
      }).metadata,
    ).toEqual(metadata);
  });

  it.each([
    { agents: [] },
    { agents: ["codex", "codex"] },
    { agents: ["unknown"] },
    { endpoint: "model" },
    { endpoint: "ep-" },
    { endpoint: "ep-a\n" },
    { id: "../ark-model" },
    { id: "ark-UPPER" },
    { id: "ark-a\n" },
    { contextWindow: 0 },
    { contextWindow: 1.5 },
    { wire_api: "chat" },
    { metadata: { source: "network" } },
    { metadata: { inputModalities: ["unknown"] } },
    { metadata: { api_key: "sk-secret" } },
    { key: "sk-secret" },
  ])("rejects invalid connection fields %j", (patch) => {
    expect(ArkConnectionInputSchema.safeParse({ ...input, ...patch }).success).toBe(false);
  });
});

describe("Ark operations and diagnostics", () => {
  it.each(["check", "test"])("requires a connection source for %s", (action) => {
    expect(ArkConnectionOperationSchema.safeParse({ action }).success).toBe(false);
    expect(ArkConnectionOperationSchema.safeParse({ action, connection: input }).success).toBe(
      true,
    );
    expect(
      ArkConnectionOperationSchema.safeParse({ action, connectionId: "ark-model-1" }).success,
    ).toBe(true);
  });

  it("requires a draft for save and a safe id for remove", () => {
    expect(
      ArkConnectionOperationSchema.safeParse({ action: "save", connectionId: "ark-model-1" })
        .success,
    ).toBe(false);
    expect(
      ArkConnectionOperationSchema.safeParse({ action: "save", connection: input }).success,
    ).toBe(true);
    expect(
      ArkConnectionOperationSchema.safeParse({ action: "remove", connection: input }).success,
    ).toBe(false);
    expect(
      ArkConnectionOperationSchema.safeParse({ action: "remove", connectionId: "ark-model-1" })
        .success,
    ).toBe(true);
    expect(
      ArkConnectionOperationSchema.safeParse({ action: "remove", connectionId: "../model" })
        .success,
    ).toBe(false);
    expect(ArkConnectionOperationSchema.safeParse({ action: "list" }).success).toBe(false);
  });

  it("keeps diagnostics typed and requires explicit verification", () => {
    const diagnostic = {
      credential: {
        envVar: "ARK_API_KEY",
        status: "missing",
        message: "Set the environment variable",
      },
      agents: [{ agent: "claude", status: "unsupported", message: "Requires messages API" }],
      warnings: ["Not tested"],
      verified: false,
    };
    expect(ArkConnectionDiagnosticSchema.parse(diagnostic)).toEqual(diagnostic);
    expect(
      ArkConnectionDiagnosticSchema.safeParse({
        ...diagnostic,
        credential: { envVar: "ARK_API_KEY", status: "unknown" },
      }).success,
    ).toBe(false);
    expect(
      ArkConnectionDiagnosticSchema.safeParse({ ...diagnostic, verified: undefined }).success,
    ).toBe(false);
    expect(
      ArkConnectionResultSchema.parse({
        connections: {},
        diagnostic,
        providerIds: [],
        saved: false,
      }).diagnostic,
    ).toEqual(diagnostic);
  });
});
