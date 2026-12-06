import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import type { AgentTimelineItem } from "../agent/agent-sdk-types.js";
import { MemoryReadAudit, MemoryReadAuditStore } from "./memory-read-audit.js";
import { PaseoMemoryStore } from "./memory-store.js";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

async function fixture(enabled = true) {
  const home = mkdtempSync(path.join(tmpdir(), "memory-read-audit-"));
  homes.push(home);
  const store = await PaseoMemoryStore.open({ paseoHome: home, logger: pino({ level: "silent" }) });
  const detail = await store.upsertExtractedMemory({
    title: "RPC evidence",
    category: "procedure",
    content: "SECRET_MEMORY_BODY",
    keywords: ["rpc"],
    confidence: 1,
    importance: 1,
    sourceAgentId: "source",
    origin: "explicit",
    scopes: [
      { type: "project", id: "other" },
      { type: "assistant", id: "settlement" },
    ],
  });
  const state = await store.getState();
  const totalDocumentPath = path.join(home, "memory", "agent-indexes", "agent.md");
  const overview = state.overviewDocuments!.find((d) => d.scope.type === "assistant")!.path;
  const visibleDetail = detail.scopeDocuments!.find((d) => d.scope.type === "assistant")!.path;
  const audit = new MemoryReadAudit({
    agentId: "agent",
    cwd: home,
    enabled,
    state,
    scopes: [{ type: "assistant", id: "settlement" }],
    totalDocumentPath,
  });
  return { home, store, state, detail, visibleDetail, overview, totalDocumentPath, audit };
}

function read(filePath: string, callId = filePath, status = "completed"): AgentTimelineItem {
  return {
    type: "tool_call",
    name: "Read",
    callId,
    status,
    error: status === "failed" ? "SECRET_ERROR" : null,
    detail: { type: "read", filePath, content: "SECRET_MEMORY_BODY" },
  } as AgentTimelineItem;
}

function shell(command: string, output = "SECRET_MEMORY_BODY", exitCode = 0): AgentTimelineItem {
  return {
    type: "tool_call",
    name: "Shell",
    callId: command,
    status: "completed",
    error: null,
    detail: { type: "shell", command, output, exitCode },
  };
}

describe("memory read audit", () => {
  test("records actual completed reads of visible projections without bodies", async () => {
    const f = await fixture();
    f.audit.observe(read(f.totalDocumentPath));
    f.audit.observe(read(f.overview));
    f.audit.observe(read(path.relative(f.home, f.visibleDetail), "detail"));
    f.audit.observe(read(f.visibleDetail, "detail"));
    f.audit.observe(read(f.detail.path)); // Primary path belongs to another Project.
    const result = f.audit.finish({ outcome: "completed", turnId: "turn" });
    expect(result.status).toBe("details_read");
    expect(result.totalDocumentRead).toBe(true);
    expect(result.overviewPaths).toEqual([f.overview]);
    expect(result.memoryIds).toEqual([f.detail.id]);
    expect(JSON.stringify(result)).not.toContain("SECRET");
    expect(JSON.stringify(result)).not.toContain(f.detail.path);
  });

  test("available paths, running calls, missing results and assistant claims are unobserved", async () => {
    const f = await fixture();
    f.audit.observe(read(f.visibleDetail, "pending", "running"));
    f.audit.observe({
      ...read(f.visibleDetail, "empty"),
      detail: { type: "read", filePath: f.visibleDetail },
    } as AgentTimelineItem);
    f.audit.observe({ type: "assistant_message", text: "I checked all memory." });
    expect(f.audit.finish({ outcome: "completed" }).status).toBe("not_observed");
  });

  test("recognizes only literal single-file cat commands with successful nonempty output", async () => {
    const f = await fixture();
    for (const command of [
      `cat '${f.visibleDetail}' | head`,
      `cat '${f.visibleDetail}'; false`,
      `cat '${f.visibleDetail}' '${f.overview}'`,
      `cat "$(printf '%s' '${f.visibleDetail}')"`,
      `python3 -c 'print("${f.visibleDetail}")'`,
    ])
      f.audit.observe(shell(command));
    f.audit.observe(shell(`cat '${f.visibleDetail}'`, "", 0));
    f.audit.observe(shell(`cat '${f.visibleDetail}'`, "failed", 1));
    expect(f.audit.finish({ outcome: "completed" }).memoryIds).toEqual([]);
    f.audit.observe(shell(`cat -- '${path.relative(f.home, f.visibleDetail)}'`));
    expect(f.audit.finish({ outcome: "completed" }).memoryIds).toEqual([f.detail.id]);
  });

  test("distinguishes off, empty visibility, overview checks and read failures", async () => {
    const f = await fixture(false);
    f.audit.observe(read(f.visibleDetail));
    expect(f.audit.finish({ outcome: "completed" }).status).toBe("disabled");
    const empty = new MemoryReadAudit({
      agentId: "empty",
      cwd: f.home,
      enabled: true,
      state: f.state,
      scopes: [{ type: "project", id: "unrelated" }],
      totalDocumentPath: f.totalDocumentPath,
    });
    expect(empty.finish({ outcome: "completed" }).status).toBe("no_visible_memory");
    const checked = await fixture();
    checked.audit.observe(read(checked.totalDocumentPath));
    expect(checked.audit.finish({ outcome: "completed" }).status).toBe("not_observed");
    checked.audit.observe(read(checked.overview));
    expect(checked.audit.finish({ outcome: "completed" }).status).toBe("overview_checked");
    const failed = await fixture();
    failed.audit.observe(read(failed.visibleDetail, "failed", "failed"));
    expect(failed.audit.finish({ outcome: "failed" })).toMatchObject({
      status: "read_failed",
      memoryIds: [],
      failedPaths: [failed.visibleDetail],
    });
  });

  test("excludes expired details even when their files are still on disk", async () => {
    const f = await fixture();
    await f.store.update({ detailEdits: [{ id: f.detail.id, status: "expired" }] });
    const audit = new MemoryReadAudit({
      agentId: "agent",
      cwd: f.home,
      enabled: true,
      state: await f.store.getState(),
      scopes: [{ type: "assistant", id: "settlement" }],
      totalDocumentPath: f.totalDocumentPath,
    });
    audit.observe(read(f.visibleDetail));
    expect(audit.finish({ outcome: "completed" }).memoryIds).toEqual([]);
  });

  test("persists private bounded audits across restarts with age-based retention", async () => {
    const f = await fixture();
    f.audit.observe(read(f.visibleDetail));
    const record = f.audit.finish({ outcome: "completed", turnId: "one" });
    const disk = new MemoryReadAuditStore(f.home);
    for (let i = 0; i < 505; i++) await disk.append({ ...record, id: `record-${i}` });
    const auditsPath = path.join(f.home, "memory", "read-audits", "recent.json");
    const records = JSON.parse(readFileSync(auditsPath, "utf8"));
    expect(records).toHaveLength(500);
    expect(records[0].id).toBe("record-5");
    expect(statSync(auditsPath).mode & 0o777).toBe(0o600);
    await new MemoryReadAuditStore(f.home).append({
      ...record,
      id: "stale",
      createdAt: "2000-01-01T00:00:00.000Z",
    });
    const persisted = readFileSync(auditsPath, "utf8");
    expect(persisted).not.toContain("stale");
    expect(persisted).not.toContain("SECRET");
  });

  test("bounds per-turn call tracking without retaining arbitrary tool events", async () => {
    const f = await fixture();
    for (let index = 0; index < 520; index++) {
      f.audit.observe(read(f.visibleDetail, `call-${index}`));
    }
    expect(f.audit.finish({ outcome: "completed" })).toMatchObject({
      truncated: true,
      memoryIds: [f.detail.id],
    });
  });

  test("bounds persisted audit bytes as well as record count", async () => {
    const f = await fixture();
    const disk = new MemoryReadAuditStore(f.home);
    const record = f.audit.finish({ outcome: "completed" });
    for (let index = 0; index < 30; index++) {
      await disk.append({
        ...record,
        id: `large-${index}`,
        overviewPaths: Array.from({ length: 128 }, (_, i) => `${i}/${"x".repeat(1000)}`),
      });
    }
    expect(statSync(disk.path).size).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(readFileSync(disk.path, "utf8")).toContain("large-29");
  });
});
