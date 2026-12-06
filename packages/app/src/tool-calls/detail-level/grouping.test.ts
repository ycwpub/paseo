import { describe, expect, it } from "vitest";
import type { StreamItem, ThoughtItem, ToolCallItem } from "@/types/stream";
import {
  groupLiveToolCalls,
  isGroupableToolCall,
  prepareGroupedHistory,
  type ToolCallRun,
} from "./grouping";

const buildGroup = (run: ToolCallRun) => run;
function tool(id: string, turnId = "turn"): ToolCallItem {
  return {
    kind: "tool_call",
    id,
    turnId,
    timestamp: new Date(0),
    payload: {
      source: "agent",
      data: {
        provider: "codex",
        callId: id,
        name: "shell",
        status: "completed",
        error: null,
        detail: { type: "shell", command: id },
      },
    },
  };
}
function thought(source?: ThoughtItem["source"]): ThoughtItem {
  return {
    kind: "thought",
    id: "thought",
    turnId: "turn",
    source,
    text: "Checking the implementation",
    timestamp: new Date(0),
    status: "ready",
  };
}

describe("tool grouping boundaries", () => {
  it("keeps text commentary outside groups while reasoning follows expansion settings", () => {
    expect(isGroupableToolCall(thought("text"))).toBe(false);
    expect(isGroupableToolCall(thought("thinking"))).toBe(true);
    expect(isGroupableToolCall(thought())).toBe(true);
    expect(isGroupableToolCall(thought("thinking"), true)).toBe(false);
  });

  it("preserves commentary as a separate retained row between tool runs", () => {
    const tail = [tool("a"), tool("b"), thought("text"), tool("c"), tool("d")];
    const result = prepareGroupedHistory({ tail, buildGroup });
    expect(result.tail.map((item) => item.id)).toEqual(["a", "thought", "c"]);
    expect(result.groupsByHostId.get("a")?.calls.map((item) => item.id)).toEqual(["a", "b"]);
    expect(result.groupsByHostId.get("c")?.calls.map((item) => item.id)).toEqual(["c", "d"]);
  });

  it("seals a retained run when live commentary arrives and starts a new live run", () => {
    const history = prepareGroupedHistory({ tail: [tool("a"), tool("b")], buildGroup });
    const commentary = thought("text");
    const result = groupLiveToolCalls({
      history,
      head: [commentary, tool("c"), tool("d")],
      isTurnActive: true,
      buildGroup,
    });
    expect(result.head.map((item) => item.id)).toEqual(["thought", "c"]);
    expect(result.groupsByHostId.get("a")?.calls.map((item) => item.id)).toEqual(["a", "b"]);
    expect(result.groupsByHostId.get("a")?.isSealed).toBe(true);
    expect(result.groupsByHostId.get("c")?.isSealed).toBe(false);
  });

  it("preserves canonical turn boundaries in both retained and live runs", () => {
    const tail: StreamItem[] = [tool("a"), tool("b"), tool("c", "next")];
    const history = prepareGroupedHistory({ tail, buildGroup });
    const result = groupLiveToolCalls({
      history,
      head: [tool("d", "next"), tool("e", "last"), tool("f", "last")],
      isTurnActive: false,
      buildGroup,
    });
    expect(result.groupsByHostId.get("a")?.calls.map((item) => item.id)).toEqual(["a", "b"]);
    expect(result.groupsByHostId.get("c")?.calls.map((item) => item.id)).toEqual(["c", "d"]);
    expect(result.groupsByHostId.get("e")?.calls.map((item) => item.id)).toEqual(["e", "f"]);
  });
});
