import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const bootstrap = readFileSync(new URL("../bootstrap.ts", import.meta.url), "utf8");
const manager = readFileSync(new URL("../agent/agent-manager.ts", import.meta.url), "utf8");
const claude = readFileSync(new URL("../agent/providers/claude/agent.ts", import.meta.url), "utf8");
const codex = readFileSync(
  new URL("../agent/providers/codex-app-server-agent.ts", import.meta.url),
  "utf8",
);
const trae = readFileSync(new URL("../agent/providers/trae-acp-agent.ts", import.meta.url), "utf8");

describe("configured Agent Hooks provider wiring", () => {
  it("loads current daemon Hook config into every new launch context", () => {
    expect(bootstrap).toContain("daemonConfigStore.get().agentHooks");
    expect(manager).toContain("context.configuredAgentHooks");
  });

  it("wires Claude, Codex, and Trae without replacing existing hooks", () => {
    expect(claude).toContain("createClaudeConfiguredHooks");
    expect(claude).toContain("mergeClaudeHooks(");
    expect(codex).toContain("appendConfiguredHooksToNativeConfig");
    expect(trae).toContain("buildTraeConfiguredHookArgs");
    expect(trae).toContain("TRAE_TOOL_AUDIT_MATCHER");
  });
});
