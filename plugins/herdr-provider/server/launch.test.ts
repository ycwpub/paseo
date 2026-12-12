import { execCommand } from "@getpaseo/plugin/server";
import { expect, test } from "vitest";
import { buildLaunch, shellCommand, unsupportedKind } from "./launch.js";
import type { ProviderSessionConfig } from "@getpaseo/plugin/server/provider";

const config: ProviderSessionConfig = {
  cwd: "/tmp",
  env: {},
  settings: {},
  mcpServers: {},
  persist: true,
};

test("fallback arguments survive a real shell without evaluation", async () => {
  const values = ["with space", "a'b", "$(exit 17)", "line\nbreak"];
  const command = shellCommand("printf", ["%s\\n", ...values]);
  const result = await execCommand("/bin/sh", ["-c", command]);
  expect(result.stdout).toBe(values.join("\n") + "\n");
  expect(() => shellCommand("codex", ["bad\0value"])).toThrow();
});

test("Claude MCP config is structured and approvals are exact, never global bypass", () => {
  const launch = buildLaunch({
    ...config,
    mode: "claude",
    mcpServers: { docs: { type: "stdio", command: "docs", args: ["a'b"], env: { A: "B" } } },
    toolPolicy: { preapproved: [{ kind: "mcp", server: "docs", tool: "lookup" }] },
  });
  const json = launch.args[launch.args.indexOf("--mcp-config") + 1];
  expect(JSON.parse(json!)).toEqual({
    mcpServers: { docs: { type: "stdio", command: "docs", args: ["a'b"], env: { A: "B" } } },
  });
  expect(launch.args).toContain("--strict-mcp-config");
  expect(launch.args).toContain("mcp__docs__lookup");
  expect(launch.args.join(" ")).not.toMatch(/skip-permissions|bypass|yolo|allow-all/);
});

test("unsupported and ambiguous tool requests fail before launch", () => {
  expect(() =>
    buildLaunch({
      ...config,
      mode: "codex",
      mcpServers: { docs: { type: "stdio", command: "docs" } },
    }),
  ).toThrow(/Claude/i);
  expect(() =>
    buildLaunch({
      ...config,
      mode: "claude",
      toolPolicy: { preapproved: [{ kind: "mcp", server: "docs", tool: "*" }] },
    }),
  ).toThrow();
  expect(() =>
    buildLaunch({
      ...config,
      mode: "claude",
      mcpServers: { a__b: { type: "stdio", command: "docs" } },
    }),
  ).toThrow();
  expect(unsupportedKind({ code: "invalid_params", message: "authorization denied" })).toBe(false);
  expect(unsupportedKind({ code: "unsupported_agent", message: "unsupported kind" })).toBe(true);
});
