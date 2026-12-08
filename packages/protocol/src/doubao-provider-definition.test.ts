import { describe, expect, it } from "vitest";
import {
  AGENT_PROVIDER_DEFINITIONS,
  AGENT_PROVIDER_IDS,
  BUILTIN_PROVIDER_IDS,
  getAgentProviderDefinition,
  getModeVisuals,
  getUnattendedModeId,
  isValidAgentProvider,
} from "./provider-manifest.js";

describe("public Doubao provider definition", () => {
  it("registers once before derived IDs and preserves array order and object identity", () => {
    const definition = getAgentProviderDefinition("doubao");
    expect(AGENT_PROVIDER_DEFINITIONS.at(-1)).toBe(definition);
    expect(AGENT_PROVIDER_DEFINITIONS.filter((d) => d.id === "doubao")).toHaveLength(1);
    expect(BUILTIN_PROVIDER_IDS).toEqual(AGENT_PROVIDER_DEFINITIONS.map((d) => d.id));
    expect(AGENT_PROVIDER_IDS).toBe(BUILTIN_PROVIDER_IDS);
    expect(BUILTIN_PROVIDER_IDS.at(-1)).toBe("doubao");
    expect(isValidAgentProvider("doubao")).toBe(true);
  });

  it("preserves the current dynamic-mode definition without voice or static modes", () => {
    expect(getAgentProviderDefinition("doubao")).toEqual({
      id: "doubao",
      label: "Doubao",
      description: "Doubao CLI 原生会话、流式输出与工具展示；交互审批和 MCP 注入暂不支持",
      defaultModeId: "ask_risky",
      modes: [],
    });
    expect(getUnattendedModeId("doubao")).toBeUndefined();
    expect(getModeVisuals("doubao", "ask_risky", AGENT_PROVIDER_DEFINITIONS)).toBeUndefined();
    expect(getAgentProviderDefinition("opencode").defaultModeId).toBeNull();
  });
});
