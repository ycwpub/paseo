import { existsSync, readFileSync } from "node:fs";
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
function readOptional(relativePath: string): string {
  const fileUrl = new URL(relativePath, import.meta.url);
  return existsSync(fileUrl) ? readFileSync(fileUrl, "utf8") : "";
}
const linksSource = readOptional("./security-request-history-links.tsx");
const historyPageSource = readOptional("./security-request-history-page.tsx");
const typesPageSource = readOptional("./security-request-types-page.tsx");
const paginationSource = readOptional("./security-request-pagination-controls.tsx");

describe("security request history UI integration", () => {
  it("moves tool request history and request types to independent pages", () => {
    expect(linksSource).toContain("查看请求历史");
    expect(linksSource).toContain("查看请求类型");
    expect(historyPageSource).toContain("开始时间");
    expect(historyPageSource).toContain("结束时间");
    expect(historyPageSource).toContain("请求类型");
    expect(historyPageSource).toContain("删除已选");
    expect(typesPageSource).toContain("请求类型");
    expect(typesPageSource).toContain("加入白名单");
    expect(typesPageSource).toContain("加入黑名单");
    expect(paginationSource).toContain("每页条数");
    expect(sectionSource).toContain("securityRequestHistory");
  });

  it("opens independent HTTP and tool pages from Host Security", () => {
    expect(hostSource).toContain('kind="external_proxy"');
    expect(hostSource).toContain('scope="global"');
    expect(hostSource).toContain("SecurityRequestHistoryLinks");
    expect(hostSource).toContain("SecurityRequestTypesPage");
    expect(hostSource).toContain("SecurityRequestHistoryPage");
    expect(hostSource).toContain("ExternalProxyRequestTypesPage");
    expect(hostSource).toContain("hasEquivalentHttpRule");
    expect(hostSource).not.toContain("SecurityRequestHistorySection");
  });

  it("opens Project-scoped tool pages without losing the Project draft", () => {
    expect(projectEditorSource).toContain('kind="external_proxy"');
    expect(projectEditorSource).toContain("onOpenProxyHistory");
    expect(projectEditorSource).toContain("onOpenProxyTypes");
    expect(projectEditorSource).toContain("SecurityRequestHistoryLinks");
    expect(projectScreenSource).toContain("SecurityRequestTypesPage");
    expect(projectScreenSource).toContain("SecurityRequestHistoryPage");
    expect(projectScreenSource).toContain("securityRequestDetailVisible");
    expect(projectScreenSource).toContain("onSecurityRequestPageChange");
    expect(projectScreenSource).toContain("serverId={serverId}");
    expect(projectScreenSource).toContain("projectId={projectId}");
  });
});
