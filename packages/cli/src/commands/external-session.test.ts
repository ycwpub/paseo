import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCli } from "../cli.js";
import { runLocalExternalSessionDiscover } from "@getpaseo/server/extensions";
import {
  runExternalSessionAttach,
  runExternalSessionDetach,
  runExternalSessionDiscover,
  runExternalSessionList,
  runExternalSessionListBindings,
  runExternalSessionSend,
  type ExternalSessionOptions,
} from "./external-session.js";

// 仅替换 discovery 入口为 mock，其余导出保留原实现（沿用 lark/history 测试范式）。
vi.mock("@getpaseo/server/extensions", async (original) => ({
  ...(await original<object>()),
  runLocalExternalSessionDiscover: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.PASEO_PASSWORD;
});

/** 取真实（未被 mock）的 discovery 实现，用于注入 adapter 做纯推导断言。 */
async function realDiscover() {
  const actual = await vi.importActual<typeof import("@getpaseo/server/extensions")>(
    "@getpaseo/server/extensions",
  );
  return actual.runLocalExternalSessionDiscover;
}

describe("runLocalExternalSessionDiscover（discovery）", () => {
  it("由 mock processes 正确推导 exclusiveLease / shared", async () => {
    const processes = [
      {
        pid: 100,
        startTime: 1_700_000_000_000,
        executable: "login",
        uid: 0,
        sourceEndpoint: "/dev/ttys000",
        nativeSession: null,
      },
      {
        pid: 101,
        startTime: 1_700_000_000_001,
        executable: "-bash",
        uid: 501,
        sourceEndpoint: "/dev/ttys001",
        nativeSession: null,
      },
      {
        pid: 102,
        startTime: 1_700_000_000_002,
        executable: "zsh",
        uid: 501,
        sourceEndpoint: "/dev/ttys001",
        nativeSession: null,
      },
    ];

    const result = await (
      await realDiscover()
    )({
      adapter: {
        listProcesses: async () => processes,
        resolveTtyOwner: async () => [],
        readEndpointOutput: async () => "",
        sendInput: async () => {},
      },
    });

    expect(result.processes).toEqual(processes);
    expect(result.sessions.map((session) => session.identity.pid)).toEqual([100, 101, 102]);
    expect(result.sessions[0]).toMatchObject({ exclusiveLease: true, shared: false });
    expect(result.sessions[1]).toMatchObject({ exclusiveLease: false, shared: true });
    expect(result.sessions[2]).toMatchObject({ exclusiveLease: false, shared: true });
  });

  it("listProcesses 抛错时向上传播（不吞）", async () => {
    const failure = new Error("ps 枚举失败");

    await expect(
      (await realDiscover())({
        adapter: {
          listProcesses: async () => {
            throw failure;
          },
          resolveTtyOwner: async () => [],
          readEndpointOutput: async () => "",
          sendInput: async () => {},
        },
      }),
    ).rejects.toThrow("ps 枚举失败");
  });
});

describe("external-session CLI list 命令", () => {
  it("--json 输出 sessions/processes 结构，且调用 discovery 入口", async () => {
    const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.mocked(runLocalExternalSessionDiscover).mockResolvedValue({
      sessions: [
        {
          identity: {
            pid: 100,
            startTime: 1_700_000_000_000,
            executable: "login",
            uid: 0,
            sourceEndpoint: "/dev/ttys000",
            nativeSession: null,
          },
          exclusiveLease: true,
          shared: false,
        },
      ],
      processes: [
        {
          pid: 100,
          startTime: 1_700_000_000_000,
          executable: "login",
          uid: 0,
          sourceEndpoint: "/dev/ttys000",
          nativeSession: null,
        },
      ],
    });

    await createCli()
      .exitOverride()
      .parseAsync(["node", "paseo", "external-session", "list", "--json"]);

    expect(runLocalExternalSessionDiscover).toHaveBeenCalledTimes(1);
    const jsonOutput = output.mock.calls.map((call) => call[0]).join("");
    const parsed = JSON.parse(jsonOutput) as { sessions: unknown[]; processes: unknown[] };
    expect(parsed.sessions).toHaveLength(1);
    expect(parsed.processes).toHaveLength(1);
  });

  it("discovery 失败时包装为 EXTERNAL_SESSION_DISCOVERY_FAILED 并透传信息", async () => {
    vi.mocked(runLocalExternalSessionDiscover).mockRejectedValue(new Error("无法枚举进程"));

    await expect(runExternalSessionList()).rejects.toMatchObject({
      code: "EXTERNAL_SESSION_DISCOVERY_FAILED",
      message: "无法枚举进程",
    });
  });
});

describe("external-session attach/send/detach（经 daemon HTTP route）", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  function opts(overrides: Record<string, unknown> = {}): ExternalSessionOptions {
    return { host: "localhost:6767", ...overrides } as ExternalSessionOptions;
  }

  function mockResponse(status: number, body: unknown): unknown {
    return { status, json: async () => body };
  }

  function fetchBody(): Record<string, unknown> {
    const call = fetchMock.mock.calls.at(-1);
    const init = call?.[1] as { body?: string } | undefined;
    return JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
  }

  it("attach 成功经 HTTP POST 输出 binding", async () => {
    const binding = { bindingId: "b1", identity: { pid: 100 } };
    fetchMock.mockResolvedValue(mockResponse(200, { binding }));

    const result = await runExternalSessionAttach(
      opts({ pid: "100", startTime: "1700000000000", executable: "zsh", exclusive: true }),
    );

    expect(result.data.binding).toEqual(binding);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, { method: string }];
    expect(url).toBe("http://localhost:6767/api/terminal/attach");
    expect(init.method).toBe("POST");
    expect(fetchBody()).toMatchObject({
      identity: { pid: 100, startTime: 1700000000000, executable: "zsh" },
      exclusiveLease: true,
      requireIsolation: false,
    });
  });

  it("attach 被拒绝时包装为 EXTERNAL_SESSION_ATTACH_FAILED 并透传 reason", async () => {
    fetchMock.mockResolvedValue(mockResponse(400, { reason: "already-attached" }));

    await expect(
      runExternalSessionAttach(opts({ pid: "100", startTime: "1700000000000", executable: "zsh" })),
    ).rejects.toMatchObject({
      code: "EXTERNAL_SESSION_ATTACH_FAILED",
      message: expect.stringContaining("already-attached"),
    });
  });

  it("send 成功经 HTTP POST 输出 binding，且 input 只进请求 body", async () => {
    const binding = { bindingId: "b1" };
    fetchMock.mockResolvedValue(mockResponse(200, { binding }));
    const secretInput = "secret-command\x1b[A";

    const result = await runExternalSessionSend(
      opts({
        binding: "b1",
        input: secretInput,
        generation: "1",
        cursor: "5",
        snapshotPid: "100",
        snapshotStartTime: "1700000000000",
        snapshotExecutable: "zsh",
      }),
    );

    expect(result.data.binding).toEqual(binding);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://localhost:6767/api/terminal/send");
    const body = fetchBody();
    expect(body.input).toBe(secretInput);
    expect(body).toMatchObject({
      bindingId: "b1",
      expectedGeneration: 1,
      expectedCursor: 5,
      snapshot: { pid: 100, startTime: 1700000000000, executable: "zsh" },
    });
  });

  it("send 被拒绝时错误信息不含 input 明文", async () => {
    const output = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    fetchMock.mockResolvedValue(mockResponse(400, { reason: "generation-mismatch" }));
    const secretInput = "super-secret-input-do-not-leak";

    await expect(
      createCli()
        .exitOverride()
        .parseAsync([
          "node",
          "paseo",
          "external-session",
          "send",
          "--host",
          "localhost:6767",
          "--binding",
          "b1",
          "--input",
          secretInput,
          "--generation",
          "1",
          "--cursor",
          "5",
          "--snapshot-pid",
          "100",
          "--snapshot-start-time",
          "1700000000000",
          "--snapshot-executable",
          "zsh",
        ]),
    ).rejects.toThrow();

    const stderr = output.mock.calls.map((call) => call[0]).join("");
    expect(stderr).not.toContain(secretInput);
    expect(stderr).toContain("generation-mismatch");
    // input 仍应进入请求 body（不因脱敏而丢失功能）。
    expect(fetchBody().input).toBe(secretInput);
  });

  it("detach 成功经 HTTP POST 输出 detached", async () => {
    fetchMock.mockResolvedValue(mockResponse(200, { detached: true }));

    const result = await runExternalSessionDetach(opts({ binding: "b1" }));

    expect(result.data.detached).toBe(true);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://localhost:6767/api/terminal/detach");
    expect(fetchBody()).toEqual({ bindingId: "b1" });
  });

  it("detach 非 2xx 时包装为 EXTERNAL_SESSION_DETACH_FAILED", async () => {
    fetchMock.mockResolvedValue(mockResponse(500, { error: "boom" }));

    await expect(runExternalSessionDetach(opts({ binding: "b1" }))).rejects.toMatchObject({
      code: "EXTERNAL_SESSION_DETACH_FAILED",
      message: expect.stringContaining("boom"),
    });
  });

  it("配置 PASEO_PASSWORD 时携带 Bearer 头，且密码不进错误信息", async () => {
    process.env.PASEO_PASSWORD = "hunter2secret";
    fetchMock.mockRejectedValue(new Error("ECONNREFUSED"));

    await expect(
      runExternalSessionAttach(opts({ pid: "100", startTime: "1700000000000", executable: "zsh" })),
    ).rejects.toMatchObject({
      code: "EXTERNAL_SESSION_ATTACH_FAILED",
      message: expect.not.stringContaining("hunter2secret"),
    });

    const init = fetchMock.mock.calls[0]?.[1] as { headers?: Record<string, string> };
    expect(init.headers?.authorization).toBe("Bearer hunter2secret");
  });

  it("list-bindings / discover 经 GET 读取 daemon 结果", async () => {
    fetchMock.mockResolvedValue(mockResponse(200, { bindings: [{ bindingId: "b1" }] }));
    const listResult = await runExternalSessionListBindings(opts());
    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://localhost:6767/api/terminal/list");
    expect(listResult.data.bindings).toEqual([{ bindingId: "b1" }]);

    fetchMock.mockResolvedValue(
      mockResponse(200, { sessions: [{ identity: { pid: 1 } }], processes: [{ pid: 1 }] }),
    );
    const discoverResult = await runExternalSessionDiscover(opts());
    expect(fetchMock.mock.calls[1]?.[0]).toBe("http://localhost:6767/api/terminal/discover");
    expect(discoverResult.data.sessions).toEqual([{ identity: { pid: 1 } }]);
  });

  it("IPC 目标拒绝 HTTP route", async () => {
    await expect(
      runExternalSessionAttach(
        opts({ host: "unix:///tmp/paseo.sock", pid: "100", startTime: "1", executable: "zsh" }),
      ),
    ).rejects.toMatchObject({
      code: "EXTERNAL_SESSION_UNSUPPORTED_TARGET",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
