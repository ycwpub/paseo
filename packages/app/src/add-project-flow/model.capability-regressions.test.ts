import { describe, expect, it } from "vitest";
import {
  applyAvailableAddProjectHosts,
  openAddProjectFlow,
  selectAddProjectTab,
  setDirectorylessProjectName,
  type AddProjectHost,
} from "./directoryless-project-model";
import { directorylessProjectView } from "./directoryless-project-options";
const HOST: AddProjectHost = {
  serverId: "host-1",
  label: "Local",
  online: true,
  canAddProject: true,
  canBrowse: true,
  canCloneGithubRepositories: true,
  canSearchGithubRepositories: true,
  canCreateDirectory: true,
  canCreateDirectorylessProject: true,
};
describe("Add Project navigation", () => {
  it("opens the multi-directory Project name page with a prefilled name", () => {
    const state = openAddProjectFlow({
      hosts: [HOST],
      preferredHostId: HOST.serverId,
      initialDirectorylessProjectName: "支付优化",
    });
    expect(state.tab).toBe("directoryless-project");
    expect(state.hostId).toBe(HOST.serverId);
    expect(state.directorylessProject.name).toBe("支付优化");
  });
  it("preserves the prefilled multi-directory Project name while hosts connect", () => {
    const initial = openAddProjectFlow({
      hosts: [],
      preferredHostId: HOST.serverId,
      initialDirectorylessProjectName: "支付优化",
    });
    const connected = applyAvailableAddProjectHosts(initial, [HOST]);
    expect(connected.tab).toBe("directoryless-project");
    expect(connected.hostId).toBe(HOST.serverId);
    expect(connected.directorylessProject.name).toBe("支付优化");
  });
  it("restores a directoryless project name after returning to the method page", () => {
    let state = openAddProjectFlow({ hosts: [HOST] });
    state = selectAddProjectTab(state, "directoryless-project");
    state = setDirectorylessProjectName(state, "Planning");
    state = selectAddProjectTab(state, "existing");
    state = selectAddProjectTab(state, "directoryless-project");
    expect(state.directorylessProject.name).toBe("Planning");
  });
});
describe("Add Project options", () => {
  it("keeps unsupported multi-directory creation discoverable but disabled", () => {
    const view = directorylessProjectView(
      "Planning",
      { ...HOST, canCreateDirectorylessProject: false },
      {
        openFolder: () => {},
        browse: () => {},
        clone: () => {},
        createFolder: () => {},
        createDirectorylessProject: () => {},
      },
    );
    expect(view.unavailable).toBe("Update the host to create multi-directory projects");
    expect(view.primary.submit).toBeNull();
  });
});
