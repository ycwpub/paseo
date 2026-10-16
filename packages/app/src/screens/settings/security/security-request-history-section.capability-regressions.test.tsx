import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sectionSource = readFileSync(
  new URL("./security-request-history-section.tsx", import.meta.url),
  "utf8",
);
const hostSource = readFileSync(new URL("./host-security-page.tsx", import.meta.url), "utf8");
const projectEditorSource = readFileSync(
  new URL("../../../projects/permissions/project-call-permissions-editor.tsx", import.meta.url),
  "utf8",
);
const projectScreenSource = readFileSync(
  new URL("../../project-settings-screen.tsx", import.meta.url),
  "utf8",
);

describe("security request history UI integration", () => {
  it("renders request type actions and batch history controls", () => {
    expect(sectionSource).toContain("请求类型");
    expect(sectionSource).toContain("请求历史");
    expect(sectionSource).toContain("加入白名单");
    expect(sectionSource).toContain("加入黑名单");
    expect(sectionSource).toContain("全选当前页");
    expect(sectionSource).toContain("删除已选");
    expect(sectionSource).toContain("加载更多");
    expect(sectionSource).toContain("securityRequestHistory");
  });

  it("wires independent HTTP and tool history into Host Security", () => {
    expect(hostSource).toContain('kind="external_proxy"');
    expect(hostSource).toContain('kind="tool_audit"');
    expect(hostSource).toContain('scope="global"');
    expect(hostSource).toContain("createHttpRuleFromHistory");
    expect(hostSource).toContain("createToolRuleFromHistory");
  });

  it("wires Project-scoped history into Project Security", () => {
    expect(projectEditorSource).toContain('scope="project"');
    expect(projectEditorSource).toContain("serverId={serverId}");
    expect(projectEditorSource).toContain("projectId={projectId}");
    expect(projectScreenSource).toContain("serverId={serverId}");
    expect(projectScreenSource).toContain("projectId={projectId}");
  });
});
