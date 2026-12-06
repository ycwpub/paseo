import { expect, test } from "vitest";
import { hasLarkTaskWorkspaceResources } from "./lark-task-workspace-resources.js";

test.each(["terminal", "service", "browser", "empty", "sibling"])(
  "protects resources owned by this workspace: %s",
  async (kind) => {
    const workspaceId = kind === "sibling" ? "other" : "task";
    const terminal = { id: "terminal", workspaceId };
    const input = {
      terminalManager: {
        listDirectories: () => ["/repo"],
        getTerminals: async () =>
          kind === "terminal" || kind === "sibling" ? ([terminal] as never) : [],
      },
      scriptRuntimeStore: {
        listForWorkspace: () =>
          kind === "service" ? ([{ workspaceId, lifecycle: "running" }] as never) : [],
      },
      browserProxyLeases: { hasWorkspace: () => kind === "browser" },
    };
    expect(await hasLarkTaskWorkspaceResources(input, "task")).toBe(
      ["terminal", "service", "browser"].includes(kind),
    );
  },
);

test("terminal enumeration errors are not mistaken for an empty workspace", async () => {
  await expect(
    hasLarkTaskWorkspaceResources(
      {
        terminalManager: {
          listDirectories: () => ["/repo"],
          getTerminals: async () => {
            throw new Error("enumeration failed");
          },
        },
        scriptRuntimeStore: { listForWorkspace: () => [] },
        browserProxyLeases: { hasWorkspace: () => false },
      },
      "task",
    ),
  ).rejects.toThrow("enumeration failed");
});
