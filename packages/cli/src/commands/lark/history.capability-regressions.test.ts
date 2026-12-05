import { afterEach, expect, test, vi } from "vitest";
import { createCli } from "../../cli.js";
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

test("history has no ambient bot fallback when agent or invocation context is missing", async () => {
  vi.stubEnv("PASEO_AGENT_ID", "");
  await expect(runLarkHistoryCommand("index", { invocation: invocationId })).rejects.toMatchObject({
    code: "MISSING_AGENT_CONTEXT",
  });
  vi.stubEnv("PASEO_AGENT_ID", "agent-one");
  await expect(runLarkHistoryCommand("index", {})).rejects.toMatchObject({
    code: "MISSING_INVOCATION_CONTEXT",
  });
  expect(runLocalLarkHistory).not.toHaveBeenCalled();
});
const invocationId = "5d8fbb2b-669c-4dce-ac7e-2b3de4341f30";

test("an environment agent ID without a launch credential is not authorization", async () => {
  vi.stubEnv("PASEO_AGENT_ID", "agent-one");
  vi.stubEnv("PASEO_AGENT_IDENTITY", "");
  await expect(runLarkHistoryCommand("index", { invocation: invocationId })).rejects.toMatchObject({
    code: "MISSING_AGENT_IDENTITY",
  });
  expect(runLocalLarkHistory).not.toHaveBeenCalled();
});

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
  ]) {
    await (
      await createCli()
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
        "--json",
      ]);
    expect(vi.mocked(runLocalLarkHistory).mock.calls.at(-1)?.[0]).toMatchObject({
      agentId: "agent-one",
      agentIdentityCredential: "launch-issued-credential",
      invocationId,
      paseoHome: "/tmp/lark-current-home",
      operation: args[0],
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
