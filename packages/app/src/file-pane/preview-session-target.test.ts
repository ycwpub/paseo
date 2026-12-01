import { expect, it } from "vitest";
import type { WorkspaceTab } from "@/workspace-tabs/model";
import { previewSessionTarget } from "./preview-session-target";

const tabs: WorkspaceTab[] = [
  { tabId: "origin", createdAt: 1, target: { kind: "agent", agentId: "origin-agent" } },
  { tabId: "other", createdAt: 2, target: { kind: "agent", agentId: "other-agent" } },
  { tabId: "draft", createdAt: 3, target: { kind: "draft", draftId: "draft" } },
  { tabId: "file", createdAt: 4, target: { kind: "file", path: "/workspace/index.html" } },
  { tabId: "explorer", createdAt: 5, target: { kind: "files" } },
];

it("keeps a preview bound to its originating conversation even when another one is focused", () => {
  expect(previewSessionTarget(tabs, "origin", "other")).toBe("origin-agent");
  expect(previewSessionTarget(tabs, "draft", "other")).toBe("draft");
});

it("uses an explicitly focused conversation but never guesses another open chat", () => {
  expect(previewSessionTarget(tabs, null, "other")).toBe("other-agent");
  expect(previewSessionTarget(tabs, null, "file")).toBeNull();
  expect(previewSessionTarget(tabs, "missing", "file")).toBeNull();
  expect(previewSessionTarget([], null, null)).toBeNull();
});

it("requires explicit selection for an Explorer parent or a closed origin, even with another chat focused", () => {
  expect(previewSessionTarget(tabs, "explorer", "other")).toBeNull();
  expect(previewSessionTarget(tabs, "missing", "other")).toBeNull();
});
