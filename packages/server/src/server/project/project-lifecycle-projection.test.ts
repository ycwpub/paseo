import { expect, test } from "vitest";
import { ProjectLifecycleProjection } from "./project-lifecycle-projection.js";
import type { SessionOutboundMessage } from "../messages.js";

const project = {
  projectId: "p",
  projectDisplayName: "P",
  projectCustomName: null,
  projectRootPath: "/tmp/p",
  projectSourceDirectory: "/tmp/p",
  projectKind: "non_git" as const,
  projectArchivedAt: "2026-12-09T00:00:00.000Z",
};
test("legacy project updates remove archived projects while preserving sequence metadata", () => {
  const projection = new ProjectLifecycleProjection();
  const message: SessionOutboundMessage = {
    type: "project.update",
    payload: { kind: "upsert", project, generation: "g", seq: 3 },
  };
  expect(projection.project(message)).toEqual({
    type: "project.update",
    payload: { kind: "remove", projectId: "p", generation: "g", seq: 3 },
  });
  const modern = {};
  projection.update({ project_lifecycle: true }, modern);
  expect(projection.project(message, modern)).toBe(message);
});
test("legacy workspace removal never recreates an archived empty project", () => {
  const projection = new ProjectLifecycleProjection();
  expect(
    projection.project({
      type: "workspace_update",
      payload: { kind: "remove", id: "w", emptyProject: project },
    }),
  ).toEqual({
    type: "workspace_update",
    payload: { kind: "remove", id: "w", removedProjectId: "p" },
  });
});
