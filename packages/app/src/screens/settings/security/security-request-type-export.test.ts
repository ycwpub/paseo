import { describe, expect, it } from "vitest";
import type { SecurityRequestTypeSummary } from "@getpaseo/protocol/messages";
import {
  collectSecurityRequestTypeSummaries,
  serializeSecurityRequestTypeExport,
} from "./security-request-type-export";

function summary(toolName: string): SecurityRequestTypeSummary {
  return {
    requestType: {
      kind: "tool",
      provider: "claude",
      toolName,
    },
    count: 1,
    latestTimestamp: "2026-10-22T11:53:47.000Z",
    latestProjectId: null,
    latestProjectName: null,
    latestAllowed: true,
  };
}

describe("security request type export", () => {
  it("collects every page under the current filter", async () => {
    const requestedCursors: Array<string | undefined> = [];
    const result = await collectSecurityRequestTypeSummaries(async (cursor) => {
      requestedCursors.push(cursor);
      return cursor
        ? {
            summaries: [summary("Write")],
            nextCursor: null,
            retentionDays: 30,
            error: null,
          }
        : {
            summaries: [summary("Read")],
            nextCursor: "page-2",
            retentionDays: 30,
            error: null,
          };
    });

    expect(requestedCursors).toEqual([undefined, "page-2"]);
    expect(result.summaries.map((item) => item.requestType)).toEqual([
      { kind: "tool", provider: "claude", toolName: "Read" },
      { kind: "tool", provider: "claude", toolName: "Write" },
    ]);
    expect(result.retentionDays).toBe(30);
  });

  it("serializes filter metadata and request types as readable JSON", () => {
    const content = serializeSecurityRequestTypeExport({
      exportedAt: "2026-10-22T12:00:00.000Z",
      scope: "project",
      projectId: "project-1",
      query: "bytedcli",
      retentionDays: 30,
      summaries: [summary("Bash")],
    });

    expect(JSON.parse(content)).toEqual({
      exportedAt: "2026-10-22T12:00:00.000Z",
      scope: "project",
      projectId: "project-1",
      query: "bytedcli",
      retentionDays: 30,
      requestTypes: [summary("Bash")],
    });
  });
});
