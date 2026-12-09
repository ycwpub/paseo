import { expect, test } from "vitest";
import {
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
  WorkspaceProjectDescriptorPayloadSchema,
  ProjectListRequestMessageSchema,
} from "./messages.js";

test.each(["archive", "restore"])(
  "project.%s requests and responses are registered",
  (operation) => {
    expect(
      SessionInboundMessageSchema.safeParse({
        type: `project.${operation}.request`,
        projectId: "p",
        requestId: "r",
      }).success,
    ).toBe(true);
    expect(
      SessionOutboundMessageSchema.safeParse({
        type: `project.${operation}.response`,
        payload: {
          projectId: "p",
          requestId: "r",
          accepted: true,
          workspaceIds: [],
          error: null,
        },
      }).success,
    ).toBe(true);
  },
);

test("project lifecycle capability and project archive timestamp remain optional", () => {
  const project = {
    projectId: "p",
    projectDisplayName: "p",
    projectRootPath: "/p",
    projectKind: "non_git",
  };
  expect(WorkspaceProjectDescriptorPayloadSchema.parse(project)).not.toHaveProperty(
    "projectArchivedAt",
  );
  expect(
    WorkspaceProjectDescriptorPayloadSchema.parse({ ...project, projectArchivedAt: null }),
  ).toHaveProperty("projectArchivedAt", null);
  expect(
    ProjectListRequestMessageSchema.parse({ type: "project.list.request", requestId: "r" }),
  ).not.toHaveProperty("includeArchived");
  expect(
    ProjectListRequestMessageSchema.parse({
      type: "project.list.request",
      requestId: "r",
      includeArchived: true,
    }),
  ).toHaveProperty("includeArchived", true);
});
