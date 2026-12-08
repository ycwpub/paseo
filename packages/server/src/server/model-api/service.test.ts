import { describe, expect, it } from "vitest";
import { isBodyWithinLimit, resolveGrantedModel, type ModelApiConfig } from "./config.js";
import { authorizeLoopbackRequest, isLoopbackHost, parseBearerToken } from "./auth.js";
import {
  parseChatCompletionRequest,
  parseChatCompletionRequestBody,
  validateJsonSchema,
  validateResponseOutput,
  type JsonSchema,
} from "./protocol.js";
import { createModelInvocationService, type ModelInvocationService } from "./service.js";

const config: ModelApiConfig = {
  clientToken: "secret-token",
  grants: [{ alias: "gpt-4", model: "gpt-4-real" }],
  maxBodyBytes: 1_000_000,
  maxConcurrency: 2,
  defaultDeadlineMs: 10_000,
  provider: "mir",
};

describe("model grant resolution", () => {
  it("resolves an authorized alias to the real model", () => {
    expect(resolveGrantedModel(config, "gpt-4")).toBe("gpt-4-real");
  });

  it("returns null for an unauthorized alias", () => {
    expect(resolveGrantedModel(config, "unknown")).toBeNull();
  });
});

describe("loopback authorization", () => {
  it("allows a valid token, loopback origin, and granted alias", () => {
    const decision = authorizeLoopbackRequest(config, {
      authorization: "Bearer secret-token",
      origin: "http://127.0.0.1:8080",
      model: "gpt-4",
    });
    expect(decision).toEqual({ allow: true, model: "gpt-4-real" });
  });

  it("rejects missing or invalid token", () => {
    expect(
      authorizeLoopbackRequest(config, {
        authorization: null,
        origin: "http://127.0.0.1:8080",
        model: "gpt-4",
      }),
    ).toEqual({
      allow: false,
      reason: "missing-token",
    });
    expect(
      authorizeLoopbackRequest(config, {
        authorization: "Bearer wrong",
        origin: "http://127.0.0.1:8080",
        model: "gpt-4",
      }),
    ).toEqual({
      allow: false,
      reason: "invalid-token",
    });
  });

  it("rejects a non-loopback or missing origin", () => {
    expect(
      authorizeLoopbackRequest(config, {
        authorization: "Bearer secret-token",
        origin: "http://evil.example.com",
        model: "gpt-4",
      }),
    ).toEqual({
      allow: false,
      reason: "origin-rejected",
    });
    expect(
      authorizeLoopbackRequest(config, {
        authorization: "Bearer secret-token",
        origin: null,
        model: "gpt-4",
      }),
    ).toEqual({
      allow: false,
      reason: "origin-rejected",
    });
    expect(
      authorizeLoopbackRequest(config, {
        authorization: "Bearer secret-token",
        origin: "http://localhost:3000",
        model: "gpt-4",
      }).allow,
    ).toBe(true);
  });

  it("rejects an ungranted model alias", () => {
    expect(
      authorizeLoopbackRequest(config, {
        authorization: "Bearer secret-token",
        origin: "http://127.0.0.1:8080",
        model: "other",
      }),
    ).toEqual({
      allow: false,
      reason: "model-not-granted",
    });
  });

  it("parses bearer tokens with tolerance for surrounding whitespace", () => {
    expect(parseBearerToken("Bearer secret-token")).toBe("secret-token");
    expect(parseBearerToken("  Bearer   secret-token  ")).toBe("secret-token");
    expect(parseBearerToken("Bearer")).toBeNull();
    expect(parseBearerToken("Basic xyz")).toBeNull();
    expect(parseBearerToken(null)).toBeNull();
  });

  it("only accepts loopback hosts deterministically", () => {
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("127.8.8.8")).toBe(true);
    expect(isLoopbackHost("::1")).toBe(true);
    expect(isLoopbackHost("[::1]")).toBe(true);
    expect(isLoopbackHost("192.168.1.5")).toBe(false);
    expect(isLoopbackHost("evil.example.com")).toBe(false);
    expect(isLoopbackHost("fe80::1")).toBe(false);
  });

  it("accepts a bracketed IPv6 loopback origin", () => {
    expect(
      authorizeLoopbackRequest(config, {
        authorization: "Bearer secret-token",
        origin: "http://[::1]:8080",
        model: "gpt-4",
      }).allow,
    ).toBe(true);
  });
});

describe("chat completion protocol", () => {
  it("parses the non-stream subset with an explicit role whitelist", () => {
    expect(
      parseChatCompletionRequest({ model: "m", messages: [{ role: "user", content: "hi" }] })
        .messages,
    ).toHaveLength(1);
    expect(() =>
      parseChatCompletionRequest({ model: "m", messages: [{ role: "tool", content: "x" }] }),
    ).toThrow();
    expect(() => parseChatCompletionRequest({ model: "m", messages: [] })).toThrow();
  });

  it("validates a bounded JSON schema subset", () => {
    const schema: JsonSchema = {
      type: "object",
      properties: {
        name: { type: "string" },
        age: { type: "integer" },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["name"],
      additionalProperties: false,
    };
    expect(validateJsonSchema(schema, { name: "x", age: 3, tags: ["a"] })).toBeNull();
    expect(validateJsonSchema(schema, { age: 3 })).toBe("missing required property: name");
    expect(validateJsonSchema(schema, { name: "x", age: "nope" })).toBe("age: expected integer");
    expect(validateJsonSchema(schema, { name: "x", extra: 1 })).toBe("unexpected property: extra");
  });

  it("validates response output against the requested schema", () => {
    const responseFormat = {
      type: "json_schema" as const,
      json_schema: {
        name: "n",
        schema: { type: "object", required: ["name"] } as JsonSchema,
      },
    };
    expect(validateResponseOutput(responseFormat, '{"name":"x"}')).toBeNull();
    expect(validateResponseOutput(responseFormat, "not json")).toBe("output is not valid JSON");
    expect(validateResponseOutput(responseFormat, "{}")).toBe("missing required property: name");
    expect(validateResponseOutput(undefined, "anything")).toBeNull();
  });

  it("returns invalid schema instead of crashing on a null schema", () => {
    const responseFormat = {
      type: "json_schema" as const,
      json_schema: { name: "n", schema: null },
    };
    expect(validateResponseOutput(responseFormat, "{}")).toBe("invalid schema");
    expect(validateJsonSchema(null, {})).toBe("invalid schema");
  });

  it("does not treat inherited prototype members as schema properties", () => {
    const schema: JsonSchema = {
      type: "object",
      properties: { toString: { type: "string" } },
    };
    // 值对象自身无 toString 属性，原型链上的 Object.prototype.toString 不应被误判为存在。
    expect(validateJsonSchema(schema, {})).toBeNull();
  });

  it("parses function proposals without executing them", () => {
    const parsed = parseChatCompletionRequest({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      functions: [{ name: "search", parameters: { type: "object" } }],
    });
    expect(parsed.functions?.[0]?.name).toBe("search");
  });

  it("enforces the body size limit before parsing", () => {
    const small = '{"model":"m","messages":[{"role":"user","content":"hi"}]}';
    expect(isBodyWithinLimit(config, Buffer.byteLength(small))).toBe(true);
    expect(parseChatCompletionRequestBody(config, small).messages).toHaveLength(1);
    expect(() =>
      parseChatCompletionRequestBody(config, "x".repeat(config.maxBodyBytes + 1)),
    ).toThrow("request body exceeds maxBodyBytes");
  });
});

describe("model invocation service", () => {
  let nowValue = 0;
  const clock = () => nowValue;

  function createService(
    overrides: Partial<Parameters<typeof createModelInvocationService>[0]> = {},
  ): ModelInvocationService {
    return createModelInvocationService({
      maxConcurrency: 2,
      defaultDeadlineMs: 1000,
      now: clock,
      ...overrides,
    });
  }

  it("starts, completes, and persists a result", () => {
    const service = createService();
    const started = service.start({ id: "inv-1", model: "gpt-4-real" });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.invocation.status).toBe("running");
    const completed = service.complete("inv-1", "result-text");
    expect(completed?.status).toBe("completed");
    expect(completed?.result).toBe("result-text");
  });

  it("enforces idempotency by rejecting a duplicate id without changing the id", () => {
    const service = createService();
    expect(service.start({ id: "inv-1", model: "m" }).ok).toBe(true);
    expect(service.start({ id: "inv-1", model: "m" })).toEqual({
      ok: false,
      reason: "duplicate-id",
    });
    // 失败不改 id：原调用仍是 running。
    expect(service.get("inv-1")?.id).toBe("inv-1");
  });

  it("rejects an empty id and bounds concurrency", () => {
    const service = createService({ maxConcurrency: 1 });
    expect(service.start({ id: " ", model: "m" })).toEqual({ ok: false, reason: "invalid-id" });
    expect(service.start({ id: "a", model: "m" }).ok).toBe(true);
    expect(service.start({ id: "b", model: "m" })).toEqual({
      ok: false,
      reason: "concurrency-limit",
    });
    expect(service.runningCount()).toBe(1);
  });

  it("bounds total capacity", () => {
    const service = createService({ maxInvocations: 1 });
    expect(service.start({ id: "a", model: "m" }).ok).toBe(true);
    expect(service.start({ id: "b", model: "m" })).toEqual({ ok: false, reason: "capacity-limit" });
  });

  it("fails and cancels, with terminal states being idempotent", () => {
    const service = createService();
    service.start({ id: "a", model: "m" });
    service.start({ id: "b", model: "m" });
    expect(service.fail("a", "boom")?.status).toBe("failed");
    expect(service.cancel("b")?.status).toBe("cancelled");
    // 终态幂等：再次 cancel 不改变状态。
    expect(service.cancel("a")?.status).toBe("failed");
    expect(service.cancel("b")?.status).toBe("cancelled");
  });

  it("reconciles a past deadline as failed without silent success", () => {
    const service = createService();
    nowValue = 0;
    service.start({ id: "a", model: "m" });
    nowValue = 1500;
    const reconciled = service.reconcile("a");
    expect(reconciled?.status).toBe("failed");
    expect(reconciled?.error).toBe("deadline exceeded");
    // 未过 deadline 的仍 running。
    nowValue = 500;
    service.start({ id: "b", model: "m" });
    expect(service.reconcile("b")?.status).toBe("running");
  });

  it("clamps an oversized deadline to the configured maximum", () => {
    const service = createService({ maxDeadlineMs: 500, defaultDeadlineMs: 1000 });
    nowValue = 0;
    const started = service.start({ id: "a", model: "m", deadlineMs: 10_000 });
    if (!started.ok) throw new Error("start failed");
    expect(started.invocation.deadlineAt).toBe(500);
  });

  it("does not expire at the exact deadline boundary", () => {
    const service = createService();
    nowValue = 0;
    service.start({ id: "a", model: "m" });
    nowValue = 1000; // deadlineAt === createdAt(0) + defaultDeadlineMs(1000)
    expect(service.reconcile("a")?.status).toBe("running");
    nowValue = 1001;
    expect(service.reconcile("a")?.status).toBe("failed");
  });

  it("returns null for unknown ids on terminal operations", () => {
    const service = createService();
    expect(service.complete("missing", "x")).toBeNull();
    expect(service.cancel("missing")).toBeNull();
    expect(service.reconcile("missing")).toBeNull();
  });

  it("取消与 fail 回收绑定推理，取消后的回收期间继续占并发槽", () => {
    const service = createService({ maxConcurrency: 1 });
    service.start({ id: "a", model: "m" });
    let aborted = 0;
    const release = service.bindAbort("a", () => {
      aborted += 1;
    });
    service.cancel("a");
    service.cancel("a");
    expect(aborted).toBe(1);
    expect(service.start({ id: "b", model: "m" })).toEqual({
      ok: false,
      reason: "concurrency-limit",
    });
    release();
    expect(service.start({ id: "b", model: "m" }).ok).toBe(true);
  });

  it("reconcile 截止和迟到 complete 同样触发 abort 而非成功", () => {
    const service = createService();
    nowValue = 0;
    service.start({ id: "a", model: "m" });
    let aborted = false;
    service.bindAbort("a", () => {
      aborted = true;
    });
    nowValue = 1500;
    expect(service.complete("a", "late")).toBeNull();
    expect(aborted).toBe(true);
    expect(service.get("a")).toMatchObject({
      status: "failed",
      result: null,
      error: "deadline exceeded",
    });
  });
});
