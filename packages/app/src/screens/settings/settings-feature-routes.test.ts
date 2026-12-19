import { describe, expect, it } from "vitest";
import {
  getHostSectionAfterHostSwitch,
  getSettingsViewServerId,
} from "./settings-feature-route-model";

describe("settings feature routes", () => {
  it.each([
    ["daemon", "host"],
    ["agent-profiles", "agents"],
    ["pair-device", "devices"],
    ["processes", "system-processes"],
    ["system-processes", "system-processes"],
    ["host", "host"],
    ["agents", "agents"],
    ["devices", "devices"],
  ] as const)("selects the canonical entry for %s", (section, canonical) => {
    expect(getHostSectionAfterHostSwitch({ kind: "host", serverId: "host", section })).toBe(
      canonical,
    );
  });

  it("keeps global and project memory under the correct host section", () => {
    expect(
      getHostSectionAfterHostSwitch({
        kind: "memory",
        serverId: "host",
      }),
    ).toBe("memory");
    expect(
      getHostSectionAfterHostSwitch({
        kind: "memory",
        serverId: "host",
        projectId: "project",
      }),
    ).toBe("projects");
    expect(
      getHostSectionAfterHostSwitch({
        kind: "resource-sync",
        serverId: "host",
        page: "memory",
      }),
    ).toBe("connections");
  });

  it("resolves the host for nested feature routes", () => {
    expect(
      getSettingsViewServerId({
        kind: "assistant",
        serverId: "host",
        assistantId: "assistant",
      }),
    ).toBe("host");
    expect(
      getSettingsViewServerId({
        kind: "resource-sync",
        serverId: "host",
        page: "knowledge",
      }),
    ).toBe("host");
    expect(
      getSettingsViewServerId({
        kind: "assistant-memory",
        serverId: "host",
        assistantId: "assistant",
      }),
    ).toBe("host");
    expect(getSettingsViewServerId({ kind: "section", section: "general" })).toBeNull();
  });

  it.each(["model-gateway", "model-aggregator", "model-api"] as const)(
    "keeps %s under Agent 与模型 with its host",
    (kind) => {
      const view = { kind, serverId: "host" } as const;
      expect(getSettingsViewServerId(view)).toBe("host");
      expect(getHostSectionAfterHostSwitch(view)).toBe("providers");
    },
  );

  it("keeps the third-level aggregator target page under Agent 与模型 with its host", () => {
    const view = { kind: "model-aggregator-target", serverId: "host", targetId: "ark" } as const;
    expect(getSettingsViewServerId(view)).toBe("host");
    expect(getHostSectionAfterHostSwitch(view)).toBe("providers");
  });

  it("keeps Assistant memory under the Assistant host section", () => {
    expect(
      getHostSectionAfterHostSwitch({
        kind: "assistant-memory",
        serverId: "host",
        assistantId: "assistant",
      }),
    ).toBe("assistants");
  });
});
