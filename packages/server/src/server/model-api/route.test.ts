import type { Request, Response } from "express";
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { ModelApiConfig } from "./config.js";
import { createModelApiRoute, createModelApiStatusRoute, type NativeInfer } from "./route.js";
import { createModelInvocationService, type ModelInvocationService } from "./service.js";

const config: ModelApiConfig = {
  enabled: true,
  clientToken: "secret-token",
  grants: [{ alias: "gpt-4", model: "gpt-4-real" }],
  maxBodyBytes: 10_000,
  maxConcurrency: 2,
  defaultDeadlineMs: 10_000,
  provider: "claude",
};

const VALID_BODY = JSON.stringify({
  model: "gpt-4",
  messages: [{ role: "user", content: "hi" }],
});

interface ChatCompletionBody {
  id: string;
  model: string;
  choices: Array<{
    index: number;
    message: { role: string; content: string };
    finish_reason: string;
  }>;
}

interface InvocationStatusBody {
  id: string;
  model: string;
  status: string;
  result: string | null;
  error: string | null;
}

function createService(
  overrides: Partial<Parameters<typeof createModelInvocationService>[0]> = {},
): ModelInvocationService {
  return createModelInvocationService({
    maxConcurrency: config.maxConcurrency,
    defaultDeadlineMs: config.defaultDeadlineMs,
    ...overrides,
  });
}

function createResponseHarness() {
  const emitter = new EventEmitter();
  let statusCode = 200;
  let body: unknown = undefined;
  const response = {
    on: emitter.on.bind(emitter),
    off: emitter.off.bind(emitter),
    headersSent: false,
    setHeader: vi.fn(),
    status: vi.fn((value: number) => {
      statusCode = value;
      return response;
    }),
    send: vi.fn((value: string) => {
      body = value;
      return response;
    }),
    json: vi.fn((value: unknown) => {
      body = value;
      return response;
    }),
  } as unknown as Response;
  return {
    response,
    disconnect: () => emitter.emit("close"),
    getStatusCode: () => statusCode,
    getBody: () => body,
  };
}

function createRequest(
  options: {
    remoteAddress?: string;
    authorization?: string;
    origin?: string;
    body?: string;
    method?: string;
    params?: Record<string, string>;
  } = {},
): Request {
  const chunks = [Buffer.from(options.body ?? "", "utf8")];
  return {
    socket: { remoteAddress: options.remoteAddress ?? "127.0.0.1" },
    headers: {
      ...(options.authorization ? { authorization: options.authorization } : {}),
      ...(options.origin ? { origin: options.origin } : {}),
    },
    params: options.params ?? {},
    method: options.method ?? "POST",
    [Symbol.asyncIterator]: () => {
      let index = 0;
      return {
        next: () => {
          if (index >= chunks.length) return Promise.resolve({ done: true, value: undefined });
          const value = chunks[index];
          index += 1;
          return Promise.resolve({ done: false, value });
        },
      };
    },
  } as unknown as Request;
}

function createNativeInfer(result: string): NativeInfer {
  return vi.fn(async () => result);
}

/** 在 signal abort 时才 reject 的 native infer，用于 deadline 用例。 */
function createAbortRejectingInfer(): NativeInfer {
  return (_request: unknown, _model: string, signal: AbortSignal) =>
    new Promise<string>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("aborted")));
    });
}

function createChatRoute(
  overrides: {
    service?: ModelInvocationService;
    nativeInfer?: NativeInfer;
    config?: ModelApiConfig;
  } = {},
) {
  return createModelApiRoute({
    config: overrides.config ?? config,
    service: overrides.service ?? createService(),
    nativeInfer: overrides.nativeInfer ?? createNativeInfer("hello"),
    logger: { warn: vi.fn() },
  });
}

const validChatRequest = () =>
  createRequest({
    authorization: "Bearer secret-token",
    origin: "http://127.0.0.1:8080",
    body: VALID_BODY,
  });

describe("model API chat completions route", () => {
  it("配置关闭时返回 503，配置读取函数动态切换后立即生效", async () => {
    let current: ModelApiConfig | undefined = { ...config, enabled: false };
    const nativeInfer = createNativeInfer("hello");
    const service = createService();
    const route = createModelApiRoute({
      config: () => current,
      service,
      nativeInfer,
      logger: { warn: vi.fn() },
    });
    const disabledResponse = createResponseHarness();
    route(validChatRequest(), disabledResponse.response, vi.fn());
    await vi.waitFor(() => expect(disabledResponse.response.json).toHaveBeenCalledTimes(1));
    expect(disabledResponse.getStatusCode()).toBe(503);
    expect(disabledResponse.getBody()).toEqual({ error: "Agent API 未开启" });
    expect(nativeInfer).not.toHaveBeenCalled();

    current = { ...config, enabled: true };
    const enabledResponse = createResponseHarness();
    route(validChatRequest(), enabledResponse.response, vi.fn());
    await vi.waitFor(() => expect(enabledResponse.response.json).toHaveBeenCalledTimes(1));
    expect(enabledResponse.getStatusCode()).toBe(200);
    expect(nativeInfer).toHaveBeenCalledTimes(1);
  });

  it("输出校验跨过 deadline 时 complete 的 null 不能渲染成 200", async () => {
    let nowCalls = 0;
    const startTime = Date.now();
    const service = createService({
      now: () => startTime + (++nowCalls >= 3 ? config.defaultDeadlineMs + 1 : 0),
    });
    const response = createResponseHarness();
    createChatRoute({ service, nativeInfer: createNativeInfer('{"name":"ok"}') })(
      createRequest({
        authorization: "Bearer secret-token",
        origin: "http://127.0.0.1:8080",
        body: JSON.stringify({
          model: "gpt-4",
          messages: [{ role: "user", content: "hi" }],
          response_format: {
            type: "json_schema",
            json_schema: { name: "n", schema: { type: "object", required: ["name"] } },
          },
        }),
      }),
      response.response,
      vi.fn(),
    );
    await vi.waitFor(() => expect(response.response.json).toHaveBeenCalledTimes(1));
    expect(service.list()[0]).toMatchObject({
      status: "failed",
      result: null,
      error: "deadline exceeded",
    });
    expect(response.getStatusCode()).toBe(408);
    expect(response.getBody()).toEqual({ error: "deadline exceeded" });
  });

  it.each(["cancelled", "failed"] as const)(
    "complete 竞态变成 %s 时按权威终态响应",
    async (terminal) => {
      const service = createService();
      const complete = service.complete;
      vi.spyOn(service, "complete").mockImplementation((id, result) => {
        if (terminal === "cancelled") service.cancel(id);
        else service.fail(id, "provider failed");
        return complete(id, result);
      });
      const response = createResponseHarness();
      createChatRoute({ service })(validChatRequest(), response.response, vi.fn());
      await vi.waitFor(() => expect(response.response.json).toHaveBeenCalledTimes(1));
      expect(service.list()[0]).toMatchObject({ status: terminal, result: null });
      expect(response.getStatusCode()).toBe(terminal === "cancelled" ? 409 : 500);
      expect(response.getBody()).toEqual({
        error: terminal === "cancelled" ? "model invocation cancelled" : "model invocation failed",
      });
    },
  );

  it("rejects non-loopback sources with 403 before reading the body", async () => {
    const nativeInfer = createNativeInfer("hello");
    const response = createResponseHarness();
    const route = createChatRoute({ nativeInfer });

    route(
      createRequest({ remoteAddress: "10.0.0.8", ...validChatRequest() }),
      response.response,
      vi.fn(),
    );

    await vi.waitFor(() => expect(response.response.json).toHaveBeenCalledTimes(1));
    expect(response.getStatusCode()).toBe(403);
    expect(nativeInfer).not.toHaveBeenCalled();
  });

  it("rejects missing and invalid bearer tokens with 401", async () => {
    for (const authorization of [undefined, "Bearer wrong"]) {
      const nativeInfer = createNativeInfer("hello");
      const response = createResponseHarness();
      const route = createChatRoute({ nativeInfer });

      route(
        createRequest({
          authorization,
          origin: "http://127.0.0.1:8080",
          body: VALID_BODY,
        }),
        response.response,
        vi.fn(),
      );

      await vi.waitFor(() => expect(response.response.json).toHaveBeenCalledTimes(1));
      expect(response.getStatusCode()).toBe(401);
      expect(nativeInfer).not.toHaveBeenCalled();
    }
  });

  it("rejects a non-loopback origin with 403", async () => {
    const nativeInfer = createNativeInfer("hello");
    const response = createResponseHarness();
    const route = createChatRoute({ nativeInfer });

    route(
      createRequest({
        authorization: "Bearer secret-token",
        origin: "http://evil.example.com",
        body: VALID_BODY,
      }),
      response.response,
      vi.fn(),
    );

    await vi.waitFor(() => expect(response.response.json).toHaveBeenCalledTimes(1));
    expect(response.getStatusCode()).toBe(403);
    expect(nativeInfer).not.toHaveBeenCalled();
  });

  it("rejects an ungranted model alias with 403", async () => {
    const nativeInfer = createNativeInfer("hello");
    const response = createResponseHarness();
    const route = createChatRoute({ nativeInfer });

    route(
      createRequest({
        authorization: "Bearer secret-token",
        origin: "http://127.0.0.1:8080",
        body: JSON.stringify({ model: "other", messages: [{ role: "user", content: "hi" }] }),
      }),
      response.response,
      vi.fn(),
    );

    await vi.waitFor(() => expect(response.response.json).toHaveBeenCalledTimes(1));
    expect(response.getStatusCode()).toBe(403);
    expect(nativeInfer).not.toHaveBeenCalled();
  });

  it("rejects an oversized body with 400", async () => {
    const response = createResponseHarness();
    const route = createChatRoute();

    route(
      createRequest({
        authorization: "Bearer secret-token",
        origin: "http://127.0.0.1:8080",
        body: "x".repeat(config.maxBodyBytes + 1),
      }),
      response.response,
      vi.fn(),
    );

    await vi.waitFor(() => expect(response.response.json).toHaveBeenCalledTimes(1));
    expect(response.getStatusCode()).toBe(400);
  });

  it("rejects a malformed body with 400", async () => {
    const response = createResponseHarness();
    const route = createChatRoute();

    route(
      createRequest({
        authorization: "Bearer secret-token",
        origin: "http://127.0.0.1:8080",
        body: "not json",
      }),
      response.response,
      vi.fn(),
    );

    await vi.waitFor(() => expect(response.response.json).toHaveBeenCalledTimes(1));
    expect(response.getStatusCode()).toBe(400);
  });

  it("returns a chat completion and persists the completed state", async () => {
    const nativeInfer = createNativeInfer("hello world");
    const service = createService();
    const response = createResponseHarness();
    const route = createChatRoute({ nativeInfer, service });

    route(validChatRequest(), response.response, vi.fn());

    await vi.waitFor(() => expect(response.response.json).toHaveBeenCalledTimes(1));
    expect(response.getStatusCode()).toBe(200);
    const body = response.getBody() as ChatCompletionBody;
    expect(body.choices[0].message.role).toBe("assistant");
    expect(body.choices[0].message.content).toBe("hello world");
    expect(body.choices[0].finish_reason).toBe("stop");
    expect(nativeInfer).toHaveBeenCalledTimes(1);
    expect(service.get(body.id)?.status).toBe("completed");
    expect(service.get(body.id)?.result).toBe("hello world");
  });

  it("fails with 422 when json_schema output is invalid and marks the invocation failed", async () => {
    const nativeInfer = createNativeInfer("not valid json");
    const service = createService();
    const response = createResponseHarness();
    const route = createChatRoute({ nativeInfer, service });

    route(
      createRequest({
        authorization: "Bearer secret-token",
        origin: "http://127.0.0.1:8080",
        body: JSON.stringify({
          model: "gpt-4",
          messages: [{ role: "user", content: "hi" }],
          response_format: {
            type: "json_schema",
            json_schema: { name: "n", schema: { type: "object", required: ["name"] } },
          },
        }),
      }),
      response.response,
      vi.fn(),
    );

    await vi.waitFor(() => expect(response.response.json).toHaveBeenCalledTimes(1));
    expect(response.getStatusCode()).toBe(422);
    const invocations = service.list();
    expect(invocations).toHaveLength(1);
    expect(invocations[0]?.status).toBe("failed");
  });

  it("deduplicates replays by id and reconciles without re-invoking inference", async () => {
    const nativeInfer = createNativeInfer("hello");
    const service = createService();
    const route = createChatRoute({ nativeInfer, service });

    const first = createResponseHarness();
    route(validChatRequest(), first.response, vi.fn());
    await vi.waitFor(() => expect(first.response.json).toHaveBeenCalledTimes(1));
    const firstId = (first.getBody() as ChatCompletionBody).id;

    const second = createResponseHarness();
    route(validChatRequest(), second.response, vi.fn());
    await vi.waitFor(() => expect(second.response.json).toHaveBeenCalledTimes(1));

    expect(nativeInfer).toHaveBeenCalledTimes(1);
    const secondBody = second.getBody() as InvocationStatusBody;
    expect(secondBody.id).toBe(firstId);
    expect(secondBody.status).toBe("completed");
    expect(secondBody.result).toBe("hello");
  });

  it("aborts native inference on deadline and fails the invocation", async () => {
    const deadlineConfig = { ...config, defaultDeadlineMs: 20 };
    const service = createModelInvocationService({
      maxConcurrency: 2,
      defaultDeadlineMs: 20,
    });
    const nativeInfer = createAbortRejectingInfer();
    const response = createResponseHarness();
    const route = createChatRoute({ nativeInfer, service, config: deadlineConfig });

    route(validChatRequest(), response.response, vi.fn());

    await vi.waitFor(() => expect(response.response.json).toHaveBeenCalledTimes(1), {
      timeout: 2000,
    });
    expect(response.getStatusCode()).toBe(408);
    const invocations = service.list();
    expect(invocations).toHaveLength(1);
    expect(invocations[0]?.status).toBe("failed");
    expect(invocations[0]?.error).toBe("deadline exceeded");
  });

  it("取消 API 传递 abort，迟到成功不覆盖取消状态", async () => {
    let signal: AbortSignal | undefined;
    let finish: (result: string) => void = () => {};
    const nativeInfer: NativeInfer = (_request, _model, inputSignal) => {
      signal = inputSignal;
      return new Promise((resolve) => {
        finish = resolve;
      });
    };
    const service = createService();
    const response = createResponseHarness();
    createChatRoute({ nativeInfer, service })(validChatRequest(), response.response, vi.fn());
    await vi.waitFor(() => expect(signal).toBeDefined());
    const id = service.list()[0].id;
    const cancelled = createResponseHarness();
    createModelApiStatusRoute({ service })(
      createRequest({ method: "POST", params: { id } }),
      cancelled.response,
      vi.fn(),
    );
    expect(signal?.aborted).toBe(true);
    finish("late success");
    await vi.waitFor(() => expect(response.response.json).toHaveBeenCalledTimes(1));
    expect(response.getStatusCode()).toBe(409);
    expect(service.get(id)).toMatchObject({ status: "cancelled", result: null });
  });

  it("客户端断开连接时取消推理且不发送完成响应", async () => {
    let signal: AbortSignal | undefined;
    const nativeInfer: NativeInfer = (_request, _model, inputSignal) => {
      signal = inputSignal;
      return createAbortRejectingInfer()(_request, _model, inputSignal);
    };
    const service = createService();
    const response = createResponseHarness();
    createChatRoute({ nativeInfer, service })(validChatRequest(), response.response, vi.fn());
    await vi.waitFor(() => expect(signal).toBeDefined());
    response.disconnect();
    expect(signal?.aborted).toBe(true);
    await vi.waitFor(() => expect(service.list()[0]?.status).toBe("cancelled"));
    expect(response.response.json).not.toHaveBeenCalled();
  });

  it("running 并发重复请求只发一次，失败后重复也不重放", async () => {
    let fail: (error: Error) => void = () => {};
    const nativeInfer = vi.fn(
      () =>
        new Promise<string>((_resolve, reject) => {
          fail = reject;
        }),
    );
    const service = createService();
    const route = createChatRoute({ nativeInfer, service });
    const first = createResponseHarness();
    const duplicate = createResponseHarness();
    route(validChatRequest(), first.response, vi.fn());
    route(validChatRequest(), duplicate.response, vi.fn());
    await vi.waitFor(() => expect(duplicate.response.json).toHaveBeenCalledTimes(1));
    expect((duplicate.getBody() as InvocationStatusBody).status).toBe("running");
    expect(nativeInfer).toHaveBeenCalledTimes(1);
    fail(new Error("provider failed"));
    await vi.waitFor(() => expect(first.response.json).toHaveBeenCalledTimes(1));
    const replay = createResponseHarness();
    route(validChatRequest(), replay.response, vi.fn());
    await vi.waitFor(() => expect(replay.response.json).toHaveBeenCalledTimes(1));
    expect((replay.getBody() as InvocationStatusBody).status).toBe("failed");
    expect(nativeInfer).toHaveBeenCalledTimes(1);
  });
});

describe("model API invocation status route", () => {
  it("cancels a running invocation and reflects the terminal state via GET", async () => {
    const nativeInfer = vi.fn(() => new Promise<string>(() => {}));
    const service = createService();
    const route = createChatRoute({ nativeInfer, service });
    const statusRoute = createModelApiStatusRoute({ service });

    const response = createResponseHarness();
    route(validChatRequest(), response.response, vi.fn());
    await vi.waitFor(() => expect(nativeInfer).toHaveBeenCalledTimes(1));

    const id = service.list()[0]?.id;
    expect(id).toBeTruthy();

    const cancelResponse = createResponseHarness();
    statusRoute(
      createRequest({ method: "POST", params: { id: id as string } }),
      cancelResponse.response,
      vi.fn(),
    );
    expect(cancelResponse.getStatusCode()).toBe(200);
    expect((cancelResponse.getBody() as InvocationStatusBody).status).toBe("cancelled");

    const getResponse = createResponseHarness();
    statusRoute(
      createRequest({ method: "GET", params: { id: id as string } }),
      getResponse.response,
      vi.fn(),
    );
    expect(getResponse.getStatusCode()).toBe(200);
    expect((getResponse.getBody() as InvocationStatusBody).status).toBe("cancelled");
  });

  it("reconciles a running invocation to failed once its deadline passes", () => {
    let nowValue = 0;
    const service = createService({ now: () => nowValue });
    const statusRoute = createModelApiStatusRoute({ service });
    service.start({ id: "inv-1", model: "gpt-4-real" });

    const before = createResponseHarness();
    statusRoute(
      createRequest({ method: "GET", params: { id: "inv-1" } }),
      before.response,
      vi.fn(),
    );
    expect((before.getBody() as InvocationStatusBody).status).toBe("running");

    nowValue = config.defaultDeadlineMs + 1;
    const after = createResponseHarness();
    statusRoute(createRequest({ method: "GET", params: { id: "inv-1" } }), after.response, vi.fn());
    expect((after.getBody() as InvocationStatusBody).status).toBe("failed");
    expect((after.getBody() as InvocationStatusBody).error).toBe("deadline exceeded");
  });

  it("rejects a non-loopback status request and unknown invocation ids", () => {
    const service = createService();
    const statusRoute = createModelApiStatusRoute({ service });

    const remote = createResponseHarness();
    statusRoute(
      createRequest({ method: "GET", remoteAddress: "10.0.0.8", params: { id: "inv-1" } }),
      remote.response,
      vi.fn(),
    );
    expect(remote.getStatusCode()).toBe(403);

    const missing = createResponseHarness();
    statusRoute(
      createRequest({ method: "GET", params: { id: "missing" } }),
      missing.response,
      vi.fn(),
    );
    expect(missing.getStatusCode()).toBe(404);
  });
});
