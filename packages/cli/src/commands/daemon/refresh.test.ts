import { describe, expect, test } from "vitest";
import { render } from "../../output/render.js";
import { daemonRefreshCommand, daemonRefreshSchema, type DaemonRefreshResult } from "./refresh.js";

function result(data: DaemonRefreshResult) {
  return { type: "single" as const, data, schema: daemonRefreshSchema };
}

describe("daemon refresh output", () => {
  test("human output reports refreshed resources", () => {
    expect(
      render(
        result({
          skills: 3,
          mcpServers: 2,
          updatedSkills: 1,
        }),
      ),
    ).toBe("已从磁盘刷新 3 个技能、2 个 MCP 服务（更新 1 个技能文件）。");
  });

  test("structured output preserves the daemon result", () => {
    const data = { skills: 3, mcpServers: 2, updatedSkills: 1 };
    expect(render(result(data), { format: "json" })).toBe(JSON.stringify(data, null, 2));
    expect(render(result(data), { format: "yaml" })).toContain("skills: 3");
  });

  test("registers refresh with daemon target and JSON options", () => {
    const command = daemonRefreshCommand();
    expect(command.name()).toBe("refresh");
    expect(command.helpInformation()).toContain("--host <host>");
    expect(command.helpInformation()).toContain("--json");
  });
});
