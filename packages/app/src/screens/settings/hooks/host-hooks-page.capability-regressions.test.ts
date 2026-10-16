import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HOST_SECTION_SLUGS } from "@/utils/host-feature-routes";

const pageSource = readFileSync(new URL("./host-hooks-page.tsx", import.meta.url), "utf8");
const settingsSource = readFileSync(new URL("../../settings-screen.tsx", import.meta.url), "utf8");

describe("Host Hooks settings page", () => {
  it("is reachable from the Host settings sidebar", () => {
    expect(HOST_SECTION_SLUGS).toContain("hooks");
    expect(settingsSource).toContain('case "hooks"');
    expect(settingsSource).toContain("<HostHooksPage");
  });

  it("exposes all Hook fields and the capability gate", () => {
    expect(pageSource).toContain('"configuredAgentHooks"');
    expect(pageSource).toContain("Hook 类型");
    expect(pageSource).toContain("环境变量（每行 KEY=VALUE）");
    expect(pageSource).toContain("失败策略");
    expect(pageSource).toContain("保存 Hooks");
  });
});
