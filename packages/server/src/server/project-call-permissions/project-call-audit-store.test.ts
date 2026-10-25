import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { it, expect } from "vitest";
import { ProjectCallAuditStore } from "./project-call-audit-store.js";
import { SecurityRequestHistoryStore } from "./security-request-history-store.js";

it("preserves HTTP content across a mixed RPC append but excludes it from legacy audit metadata", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "mixed-content-audit-"));
  try {
    const store = new ProjectCallAuditStore({ directory });
    const httpRequestContent = {
      query: "page=1",
      body: '{"name":"item"}',
      contentType: "application/json",
      bodyBytes: 15,
      bodyStatus: "captured" as const,
      truncated: false,
      redacted: false,
    };
    const base = {
      projectId: "project",
      source: "workflow",
      durationMs: 1,
      decision: {
        allowed: true,
        reason: "all_layers_allowed" as const,
        matchedRuleId: null,
        enforcement: "managed" as const,
      },
    };
    await store.append({
      ...base,
      request: { kind: "http", url: "http://example.com/items", method: "PUT" },
      httpRequestContent,
    });
    const before = new SecurityRequestHistoryStore({ directory }).list({
      scope: "global",
      kind: "external_proxy",
    });
    await store.append({
      ...base,
      request: { kind: "rpc", target: "mcp:paseo/test" },
      httpRequestContent,
    });
    expect(
      new SecurityRequestHistoryStore({ directory }).list({
        scope: "global",
        kind: "external_proxy",
      }),
    ).toEqual(before);
    const rows = readFileSync(store.filePath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ kind: "external_proxy", httpRequestContent });
    expect(rows[1]).toMatchObject({ kind: "rpc", target: "mcp:paseo/test" });
    expect(rows[1]).not.toHaveProperty("httpRequestContent");
    expect(store.list()).not.toEqual([]);
    expect(JSON.stringify(store.list())).not.toContain("httpRequestContent");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
