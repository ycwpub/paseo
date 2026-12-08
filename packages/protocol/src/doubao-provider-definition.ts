import type { AgentProviderDefinition } from "./provider-manifest.js";

export function registerDoubaoProviderDefinition(definitions: AgentProviderDefinition[]): void {
  definitions.push({
    id: "doubao",
    label: "Doubao",
    description: "Doubao CLI 原生会话、流式输出与工具展示；交互审批和 MCP 注入暂不支持",
    defaultModeId: "ask_risky",
    modes: [],
  });
}
