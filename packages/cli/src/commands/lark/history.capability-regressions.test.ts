import { afterEach, expect, test, vi } from "vitest";
import { createCliForArgv } from "../../cli.js";
import { runLocalLarkHistory } from "@getpaseo/server/extensions";
import { runLarkHistoryCommand } from "./history.js";

vi.mock("@getpaseo/server/extensions", async (original) => ({
  ...(await original<object>()),
  runLocalLarkHistory: vi.fn(),
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

test.each(["index", "topic", "group", "message", "quote", "attachment"] as const)(
  "%s has no ambient bot fallback when agent or invocation context is missing",
  async (operation) => {
    vi.stubEnv("PASEO_AGENT_ID", "");
    await expect(
      runLarkHistoryCommand(operation, { invocation: invocationId }),
    ).rejects.toMatchObject({
      code: "MISSING_AGENT_CONTEXT",
    });
    vi.stubEnv("PASEO_AGENT_ID", "agent-one");
    await expect(runLarkHistoryCommand(operation, {})).rejects.toMatchObject({
      code: "MISSING_INVOCATION_CONTEXT",
    });
    expect(runLocalLarkHistory).not.toHaveBeenCalled();
  },
);
const invocationId = "5d8fbb2b-669c-4dce-ac7e-2b3de4341f30";

test.each(["index", "topic", "group"] as const)(
  "%s leaves source defaults to the server when filters are omitted",
  async (operation) => {
    vi.stubEnv("PASEO_AGENT_ID", "agent-one");
    vi.stubEnv("PASEO_AGENT_IDENTITY", "launch-issued-credential");
    vi.mocked(runLocalLarkHistory).mockResolvedValue({ context: { invocationId } } as Awaited<
      ReturnType<typeof runLocalLarkHistory>
    >);
    await runLarkHistoryCommand(operation, { invocation: invocationId });
    expect(runLocalLarkHistory).toHaveBeenCalledWith(expect.objectContaining({ operation }));
    expect(vi.mocked(runLocalLarkHistory).mock.calls[0]?.[0]).toMatchObject({
      scope: undefined,
      threadId: undefined,
      startTime: undefined,
      endTime: undefined,
      limit: undefined,
      cursor: undefined,
    });
  },
);

test.each([
  { scope: "chat" },
  { scope: "Topic" },
  { scope: "" },
  { startTime: "not-a-date" },
  { endTime: "2026-02-30T00:00:00Z" },
  { startTime: "2026-02-29" },
  { startTime: "12/14/2026" },
  { endTime: "2026-12-15T25:00:00Z" },
  { startTime: "" },
  { startTime: "2026-12-16", endTime: "2026-12-15" },
])("rejects invalid history filters before a server read: %j", async (filters) => {
  vi.stubEnv("PASEO_AGENT_ID", "agent-one");
  vi.stubEnv("PASEO_AGENT_IDENTITY", "launch-issued-credential");
  await expect(
    runLarkHistoryCommand("index", { invocation: invocationId, ...filters }),
  ).rejects.toMatchObject({ code: "INVALID_OPTIONS" });
  expect(runLocalLarkHistory).not.toHaveBeenCalled();
});

test.each([
  ["topic", "group"],
  ["group", "topic"],
] as const)("rejects %s with conflicting --scope %s", async (operation, scope) => {
  vi.stubEnv("PASEO_AGENT_ID", "agent-one");
  vi.stubEnv("PASEO_AGENT_IDENTITY", "launch-issued-credential");
  await expect(
    runLarkHistoryCommand(operation, { invocation: invocationId, scope }),
  ).rejects.toMatchObject({ code: "INVALID_OPTIONS" });
  expect(runLocalLarkHistory).not.toHaveBeenCalled();
});

test.each(["index", "topic", "group", "message", "quote", "attachment"] as const)(
  "%s rejects an environment agent ID without a launch credential",
  async (operation) => {
    vi.stubEnv("PASEO_AGENT_ID", "agent-one");
    vi.stubEnv("PASEO_AGENT_IDENTITY", "");
    await expect(
      runLarkHistoryCommand(operation, { invocation: invocationId }),
    ).rejects.toMatchObject({
      code: "MISSING_AGENT_IDENTITY",
    });
    expect(runLocalLarkHistory).not.toHaveBeenCalled();
  },
);

test.each(["2024-02-29", "2026-12-15T08:30:00.123+08:00", "2026-12-15T00:30:00.123Z"])(
  "accepts valid ISO boundaries, including equal start/end: %s",
  async (time) => {
    vi.stubEnv("PASEO_AGENT_ID", "agent-one");
    vi.stubEnv("PASEO_AGENT_IDENTITY", "launch-issued-credential");
    vi.mocked(runLocalLarkHistory).mockResolvedValue({ context: { invocationId } } as Awaited<
      ReturnType<typeof runLocalLarkHistory>
    >);
    await runLarkHistoryCommand("index", {
      invocation: invocationId,
      scope: "topic",
      startTime: time,
      endTime: time,
    });
    expect(runLocalLarkHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: "topic",
        startTime: Date.parse(time),
        endTime: Date.parse(time),
      }),
    );
  },
);

test("root CLI registers each read operation and forwards current invocation/agent without bot defaults", async () => {
  vi.stubEnv("PASEO_AGENT_ID", "agent-one");
  vi.stubEnv("PASEO_AGENT_IDENTITY", "launch-issued-credential");
  vi.mocked(runLocalLarkHistory).mockResolvedValue({ context: { invocationId } } as Awaited<
    ReturnType<typeof runLocalLarkHistory>
  >);
  const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  for (const args of [
    ["index", "--limit", "25", "--cursor", "cursor-one"],
    ["message", "om_message"],
    ["quote"],
    ["attachment", "om_message", "file_key"],
    ["topic", "--limit", "20", "--cursor", "topic-page"],
    ["group", "--limit", "40", "--cursor", "group-page"],
  ]) {
    const scope = args[0] === "topic" ? "topic" : "group";
    await (
      await createCliForArgv(["lark", "history", ...args])
    )
      .exitOverride()
      .parseAsync([
        "node",
        "paseo",
        "lark",
        "history",
        ...args,
        "--invocation",
        invocationId,
        "--home",
        "/tmp/lark-current-home",
        "--scope",
        scope,
        "--thread",
        "omt_other_topic",
        "--start-time",
        "2026-12-14T08:00:00.125+08:00",
        "--end-time",
        "2026-12-15T00:00:00.750Z",
        "--json",
      ]);
    expect(vi.mocked(runLocalLarkHistory).mock.calls.at(-1)?.[0]).toMatchObject({
      agentId: "agent-one",
      agentIdentityCredential: "launch-issued-credential",
      invocationId,
      paseoHome: "/tmp/lark-current-home",
      operation: args[0],
      scope,
      threadId: "omt_other_topic",
      startTime: Date.parse("2026-12-14T00:00:00.125Z"),
      endTime: Date.parse("2026-12-15T00:00:00.750Z"),
    });
  }
  expect(output).toHaveBeenCalled();
  expect(output.mock.calls.map((call) => call[0]).join("")).not.toContain(
    "launch-issued-credential",
  );
  expect(vi.mocked(runLocalLarkHistory).mock.calls[0]?.[0]).toMatchObject({
    limit: 25,
    cursor: "cursor-one",
  });
  expect(vi.mocked(runLocalLarkHistory).mock.calls[3]?.[0]).toMatchObject({
    messageId: "om_message",
    key: "file_key",
  });
  expect(vi.mocked(runLocalLarkHistory).mock.calls[4]?.[0]).toMatchObject({
    limit: 20,
    cursor: "topic-page",
  });
  expect(vi.mocked(runLocalLarkHistory).mock.calls[5]?.[0]).toMatchObject({
    limit: 40,
    cursor: "group-page",
  });
});

test("invalid credentials and unresolved scope are visible without exposing bearer proofs", async () => {
  vi.stubEnv("PASEO_AGENT_ID", "agent-two");
  vi.stubEnv("PASEO_AGENT_IDENTITY", "secret-bearer-proof");
  for (const message of [
    "Agent local identity credential is missing or invalid",
    "history_scope_unresolved",
    "Authorization: Bearer secret-bearer-proof",
  ]) {
    vi.mocked(runLocalLarkHistory).mockRejectedValueOnce(new Error(message));
    const result = await runLarkHistoryCommand("index", { invocation: invocationId }).catch(
      (error: unknown) => error,
    );
    expect(result).toMatchObject({ code: "LARK_HISTORY_FAILED" });
    expect(JSON.stringify(result)).not.toContain("secret-bearer-proof");
    if (message === "history_scope_unresolved") {
      expect(result).toMatchObject({ message });
    }
  }
});
