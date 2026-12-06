import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleAgentTurnIsland } from "./agent-island";
import { dismissDesktopIsland, showDesktopIsland } from "./desktop-island";

vi.mock("./desktop-island", () => ({
  showDesktopIsland: vi.fn(),
  dismissDesktopIsland: vi.fn(),
}));

const agent = {
  serverId: "host",
  agentId: "agent",
  workspaceId: "workspace",
  agentTitle: "真实任务",
  body: "正在处理任务",
};

describe("agent turn island", () => {
  beforeEach(() => vi.clearAllMocks());

  it("routes a started turn to the task and workspace", () => {
    handleAgentTurnIsland({ ...agent, eventType: "turn_started" });
    expect(showDesktopIsland).toHaveBeenCalledWith({
      id: "host:agent",
      kind: "running",
      title: "真实任务",
      body: "正在处理任务",
      data: { serverId: "host", agentId: "agent", workspaceId: "workspace" },
    });
  });

  it("dismisses a canceled turn without clearing another task", () => {
    handleAgentTurnIsland({ ...agent, eventType: "turn_canceled" });
    expect(dismissDesktopIsland).toHaveBeenCalledWith("host:agent");
    expect(showDesktopIsland).not.toHaveBeenCalled();
  });

  it("leaves completion to the attention notification and ignores text events", () => {
    for (const eventType of ["turn_completed", "turn_failed", "assistant_message"]) {
      handleAgentTurnIsland({ ...agent, eventType });
    }
    expect(showDesktopIsland).not.toHaveBeenCalled();
    expect(dismissDesktopIsland).not.toHaveBeenCalled();
  });
});
