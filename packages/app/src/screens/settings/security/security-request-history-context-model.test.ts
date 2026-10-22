import { describe, expect, it } from "vitest";
import {
  buildSecurityHistoryContextDirectory,
  securityHistoryContextLabel,
  securityHistoryWorkspaceOptions,
} from "./security-request-history-context-model";

const projects = [
  {
    hosts: [
      {
        serverId: "host-1",
        projectId: "prj_1",
        projectName: "支付",
        projectCustomName: "结算",
        workspaces: [
          { id: "ws_1", name: "master", title: "主工作区" },
          { id: "ws_2", name: "feature" },
        ],
      },
      {
        serverId: "host-2",
        projectId: "other",
        projectName: "其他主机",
        projectCustomName: null,
        workspaces: [{ id: "foreign", name: "foreign" }],
      },
    ],
  },
  {
    hosts: [
      {
        serverId: "host-1",
        projectId: "prj_2",
        projectName: "账单",
        projectCustomName: null,
        workspaces: [{ id: "ws_3", name: "billing" }],
      },
    ],
  },
];

describe("security history context directory", () => {
  it("uses names and IDs from only the current Host", () => {
    const directory = buildSecurityHistoryContextDirectory(projects, "host-1");
    expect(directory.projects).toEqual([
      { id: "prj_1", label: "结算", description: "prj_1" },
      { id: "prj_2", label: "账单", description: "prj_2" },
    ]);
    expect(directory.workspaces).toHaveLength(3);
    expect(securityHistoryContextLabel("ws_1", directory.workspaces, "全部 Workspace")).toBe(
      "主工作区",
    );
    expect(securityHistoryContextLabel("ws_2", directory.workspaces, "全部 Workspace")).toBe(
      "feature",
    );
  });

  it("narrows Workspace candidates to the selected Project and keeps IDs searchable", () => {
    const directory = buildSecurityHistoryContextDirectory(projects, "host-1");
    expect(securityHistoryWorkspaceOptions(directory, "prj_1").map((option) => option.id)).toEqual([
      "",
      "ws_1",
      "ws_2",
    ]);
    expect(securityHistoryWorkspaceOptions(directory, "").map((option) => option.id)).toEqual([
      "",
      "ws_1",
      "ws_2",
      "ws_3",
    ]);
    expect(securityHistoryWorkspaceOptions(directory, "deleted")).toEqual([
      { id: "", label: "全部 Workspace" },
    ]);
    expect(directory.workspaces[0]?.description).toContain("ws_1");
    expect(directory.workspaces[0]?.description).toContain("结算");
  });

  it("falls back to unknown IDs and labels empty values", () => {
    const directory = buildSecurityHistoryContextDirectory([], "host");
    expect(securityHistoryContextLabel("deleted", directory.workspaces, "未关联 Workspace")).toBe(
      "deleted",
    );
    expect(securityHistoryContextLabel(undefined, directory.workspaces, "未关联 Workspace")).toBe(
      "未关联 Workspace",
    );
  });
});
