import { describe, expect, it, vi } from "vitest";
import { createLarkNativeHost } from "./native-host.js";
import { formatAgentMessage } from "../../../agent/agent-messages/envelope.js";

const binding = { botId: "b", appId: "app", chatId: "c", agentId: "a", operatorOpenId: "ou_u" };
describe("native Lark bootstrap host", () => {
  it("uses only the exact accepted turn's native prompt and durable destination", async () => {
    const rows = [
      {
        seq: 1,
        timestamp: "now",
        turnId: "t",
        item: { type: "user_message" as const, text: "display" },
        providerPromptText: formatAgentMessage({
          id: "m",
          source: { kind: "schedule" },
          text: "scheduled work",
        }),
      },
    ];
    const host = createLarkNativeHost({
      manager: { getTimelineRows: async () => rows },
      binding: async () => binding,
      plugins: { invoke: vi.fn() },
    });
    expect(await host.agentDockTurnSource("a", "wrong")).toBeNull();
    expect(await host.agentDockTurnSource("a", "t")).toEqual({ binding, origin: "schedule" });
    rows[0]!.turnId = "replacement";
    expect(await host.agentDockTurnSource("a", "t")).toBeNull();
  });
  it("submits a locked interaction through the installed plugin RPC registry", async () => {
    const invoke = vi.fn(async () => ({ accepted: true }));
    const host = createLarkNativeHost({
      manager: { getTimelineRows: async () => [] },
      binding: async () => binding,
      plugins: { invoke },
    });
    const spec = {
      pluginId: "triage",
      instanceId: "i",
      kind: "action" as const,
      title: "T",
      text: "Choose",
      actions: [{ id: "yes", label: "Yes" }],
      fields: [],
      operatorOpenId: "ou_u",
    };
    await host.agentDockOutputSubmit(binding, spec, { actionId: "yes" }, "ou_u");
    expect(invoke).toHaveBeenCalledWith(
      "triage",
      "output.submit",
      expect.objectContaining({ instanceId: "i", source: "lark", response: { actionId: "yes" } }),
    );
    await expect(
      host.agentDockOutputSubmit(binding, spec, { actionId: "yes" }, "other"),
    ).rejects.toThrow("operator");
    invoke.mockResolvedValue({ accepted: false });
    await expect(
      host.agentDockOutputSubmit(binding, spec, { actionId: "yes" }, "ou_u"),
    ).rejects.toThrow("accepted");
  });
  it("ignores rejected or assistant rows and refuses mixed exact-turn origins", async () => {
    const prompt = (source: Parameters<typeof formatAgentMessage>[0]["source"]) =>
      formatAgentMessage({ id: "m", source, text: "work" });
    const host = createLarkNativeHost({
      manager: {
        getTimelineRows: async () => [
          {
            seq: 1,
            timestamp: "now",
            turnId: "rejected",
            rejected: true,
            item: { type: "user_message", text: "work" },
            providerPromptText: prompt({ kind: "schedule" }),
          },
          {
            seq: 2,
            timestamp: "now",
            turnId: "assistant",
            item: { type: "assistant_message", text: "work" },
            providerPromptText: prompt({ kind: "schedule" }),
          },
          {
            seq: 3,
            timestamp: "now",
            turnId: "mixed",
            item: { type: "user_message", text: "work" },
            providerPromptText: prompt({ kind: "schedule" }),
          },
          {
            seq: 4,
            timestamp: "now",
            turnId: "mixed",
            item: { type: "user_message", text: "work" },
            providerPromptText: prompt(null),
          },
          {
            seq: 5,
            timestamp: "now",
            turnId: "supervision",
            item: { type: "user_message", text: "work" },
            providerPromptText: prompt({ kind: "agent-message", agentId: "supervisor" }),
          },
        ],
      },
      binding: async () => binding,
      plugins: { invoke: vi.fn() },
    });
    expect(await host.agentDockTurnSource("a", "rejected")).toBeNull();
    expect(await host.agentDockTurnSource("a", "assistant")).toBeNull();
    expect(await host.agentDockTurnSource("a", "mixed")).toBeNull();
    expect(await host.agentDockTurnSource("a", "supervision")).toEqual({
      binding,
      origin: "supervision",
    });
  });
});
