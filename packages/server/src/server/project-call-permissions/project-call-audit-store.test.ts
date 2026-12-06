import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { it, expect } from "vitest";
import { ProjectCallAuditStore } from "./project-call-audit-store.js";
import { SecurityRequestHistoryStore } from "./security-request-history-store.js";

it("persists concurrent HTTP and RPC appends from separate owners in submission order", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "concurrent-mixed-audit-"));
  try {
    const stores = [
      new ProjectCallAuditStore({ directory }),
      new ProjectCallAuditStore({ directory }),
    ];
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
    const pending = Array.from({ length: 20 }, (_, index) =>
      stores[index % 2]!.append({
        ...base,
        request:
          index % 2 === 0
            ? { kind: "http", url: `https://example.com/${index}?signature=%2F`, method: "GET" }
            : { kind: "rpc", target: `mcp:paseo/${index}` },
      }),
    );
    const reading = stores[0]!.list();
    expect(reading).toBeInstanceOf(Promise);
    await Promise.all(pending);
    expect((await reading).map((record) => record.target)).toEqual(
      Array.from({ length: 20 }, (_, index) =>
        index % 2 === 0 ? `https://example.com/${index}` : `mcp:paseo/${index}`,
      ),
    );
    const reloaded = new ProjectCallAuditStore({ directory });
    expect(await reloaded.list()).toHaveLength(20);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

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
    const before = await new SecurityRequestHistoryStore({ directory }).list({
      scope: "global",
      kind: "external_proxy",
    });
    await store.append({
      ...base,
      request: { kind: "rpc", target: "mcp:paseo/test" },
      httpRequestContent,
    });
    expect(
      await new SecurityRequestHistoryStore({ directory }).list({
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
    expect(await store.list()).not.toEqual([]);
    expect(JSON.stringify(await store.list())).not.toContain("httpRequestContent");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
