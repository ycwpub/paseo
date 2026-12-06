import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { PaseoMemoryStore } from "./memory-store.js";

describe("PaseoMemoryStore", () => {
  let paseoHome: string;
  let store: PaseoMemoryStore;

  beforeEach(async () => {
    paseoHome = await mkdtemp(path.join(tmpdir(), "paseo-memory-"));
    store = await PaseoMemoryStore.open({ paseoHome, logger: pino({ level: "silent" }) });
  });

  afterEach(async () => {
    await rm(paseoHome, { recursive: true, force: true });
  });

  test("stores a summary index and separate topic detail files", async () => {
    const detail = await store.upsertExtractedMemory({
      title: "Build workflow",
      category: "procedure",
      content: "Build the test app, install it, restart app and daemon, test, then commit.",
      keywords: ["build", "restart", "commit"],
      confidence: 0.97,
      sourceAgentId: "agent-1",
    });

    const state = await store.getState();
    expect(state.details).toHaveLength(1);
    expect(state.details[0]).toMatchObject({
      id: detail.id,
      title: "Build workflow",
      category: "procedure",
      sourceAgentIds: ["agent-1"],
      scope: { type: "global", id: "default" },
    });
    expect(state.summary).toContain("Build workflow");
    expect(state.summary).toContain("Build the test app, install it, restart app and daemon");
    expect(state.summary).toContain('"details/');
    expect(state.summary).not.toContain(detail.path);
    expect(readFileSync(state.summaryPath, "utf8")).toBe(state.summary);
    expect(readFileSync(detail.path, "utf8")).toContain("Build the test app");
  });

  test("stores one logical memory in every selected scope with one overview per level", async () => {
    const scopedStore = await PaseoMemoryStore.open({
      paseoHome,
      logger: pino({ level: "silent" }),
      resolveWorkspaceProjectId: (workspaceId) =>
        workspaceId === "workspace-1" ? "project-1" : null,
    });
    const detail = await scopedStore.upsertExtractedMemory({
      title: "Paseo CLI workflow",
      category: "procedure",
      content: "Use the paseo workflow CLI to discover reusable workflows.",
      keywords: ["cli", "skill"],
      confidence: 1,
      sourceAgentId: "agent-1",
      scopes: [
        { type: "workspace", id: "workspace-1" },
        { type: "project", id: "project-1" },
        { type: "assistant", id: "assistant-1" },
        { type: "global" },
      ],
    });

    expect(detail.scopes).toEqual([
      { type: "project", id: "project-1" },
      { type: "assistant", id: "assistant-1" },
      { type: "global", id: "default" },
    ]);
    expect(detail.scopeDocuments).toHaveLength(3);
    for (const document of detail.scopeDocuments ?? []) {
      expect(existsSync(document.path)).toBe(true);
      expect(readFileSync(document.path, "utf8")).toContain("paseo workflow CLI");
    }
    expect(
      detail.scopeDocuments?.find((document) => document.scope.type === "project")?.path,
    ).toContain("/projects/project-1/memory/details/");
    expect(
      detail.scopeDocuments?.find((document) => document.scope.type === "assistant")?.path,
    ).toContain("/assistants/assistant-1/memory/learned/details/");

    const state = await scopedStore.getState();
    const overviewPaths = state.overviewDocuments?.map((document) => document.path) ?? [];
    expect(overviewPaths).toContain(
      path.join(paseoHome, "projects", "project-1", "memory", "summary.md"),
    );
    expect(state.summary).toContain("Paseo CLI workflow");
    expect(state.summary).not.toContain("projects/project-1/memory/summary.md");
  });

  test("migrates legacy Workspace memory into its owning Project without losing content", async () => {
    const original = await store.upsertExtractedMemory({
      title: "Legacy Workspace convention",
      category: "procedure",
      content: "Keep this Workspace knowledge after the scope is removed.",
      keywords: ["migration"],
      confidence: 1,
      sourceAgentId: "agent-1",
      scope: { type: "project", id: "project-1" },
    });
    const catalogPath = path.join(paseoHome, "memory", "catalog.json");
    const catalog = JSON.parse(readFileSync(catalogPath, "utf8")) as {
      details: Array<Record<string, unknown>>;
    };
    const workspaceMemoryRoot = path.join(
      paseoHome,
      "projects",
      "project-1",
      "workspaces",
      "workspace-1",
      "memory",
    );
    const workspaceDetailPath = path.join(
      workspaceMemoryRoot,
      "details",
      path.basename(original.path),
    );
    await mkdir(path.dirname(workspaceDetailPath), { recursive: true });
    await writeFile(workspaceDetailPath, original.content);
    await rm(path.join(paseoHome, "projects", "project-1", "memory"), {
      recursive: true,
      force: true,
    });
    catalog.details[0] = {
      ...catalog.details[0],
      scope: { type: "workspace", id: "workspace-1" },
      scopes: [{ type: "workspace", id: "workspace-1" }],
    };
    await writeFile(catalogPath, JSON.stringify(catalog, null, 2));

    const migrated = await (
      await PaseoMemoryStore.open({
        paseoHome,
        logger: pino({ level: "silent" }),
        resolveWorkspaceProjectId: (workspaceId) =>
          workspaceId === "workspace-1" ? "project-1" : null,
      })
    ).getState();

    expect(migrated.details).toHaveLength(1);
    expect(migrated.details[0]).toMatchObject({
      scope: { type: "project", id: "project-1" },
      scopes: [{ type: "project", id: "project-1" }],
      content: original.content,
    });
    expect(migrated.details[0]?.path).toContain("/projects/project-1/memory/details/");
    expect(existsSync(migrated.details[0]!.path)).toBe(true);
    expect(existsSync(workspaceMemoryRoot)).toBe(false);
  });

  test("stores sibling Workspace updates as revisions in their shared Project", async () => {
    const scopedStore = await PaseoMemoryStore.open({
      paseoHome,
      logger: pino({ level: "silent" }),
      resolveWorkspaceProjectId: (workspaceId) =>
        workspaceId === "workspace-1" || workspaceId === "workspace-2" ? "project-1" : null,
    });
    for (const workspaceId of ["workspace-1", "workspace-2"]) {
      await scopedStore.upsertExtractedMemory({
        title: "Current branch",
        category: "project",
        content: `${workspaceId} uses its own branch.`,
        keywords: ["branch"],
        confidence: 1,
        sourceAgentId: `agent-${workspaceId}`,
        scopes: [
          { type: "workspace", id: workspaceId },
          { type: "project", id: "project-1" },
        ],
      });
    }

    const details = (await scopedStore.getState()).details.filter(
      (detail) => detail.title === "Current branch",
    );
    expect(details).toHaveLength(2);
    expect(details.every((detail) => detail.scope?.type === "project")).toBe(true);
    expect(details.map((detail) => detail.scope?.id)).toEqual(["project-1", "project-1"]);
    expect(details.filter((detail) => detail.status === "active")).toHaveLength(1);
    expect(details.filter((detail) => detail.status === "superseded")).toHaveLength(1);
  });

  test("does not link unrelated Project overviews from Global memory", async () => {
    await store.upsertExtractedMemory({
      title: "Project-only rollout",
      category: "project",
      content: "This rollout belongs only to project-1.",
      keywords: ["rollout"],
      confidence: 1,
      sourceAgentId: "agent-1",
      scope: { type: "project", id: "project-1" },
    });

    const state = await store.getState();
    expect(state.summary).not.toContain("Project-only rollout");
    expect(state.summary).not.toContain("projects/project-1/memory/summary.md");
    const projectOverview = state.overviewDocuments?.find(
      (document) => document.scope.type === "project" && document.scope.id === "project-1",
    );
    expect(projectOverview).toBeDefined();
    expect(readFileSync(projectOverview!.path, "utf8")).toContain("Project-only rollout");
    expect(projectOverview?.content).toContain("Project-only rollout");
  });

  test("updates a scoped overview while preserving the generated detail index", async () => {
    await store.upsertExtractedMemory({
      title: "Project convention",
      category: "project",
      content: "Use the Project-specific release process.",
      keywords: ["release"],
      confidence: 1,
      sourceAgentId: "agent-1",
      scope: { type: "project", id: "project-1" },
    });

    const updated = await store.update({
      scopeSummaryUpdates: [
        {
          scope: { type: "project", id: "project-1" },
          content: "# Project overview\n\nOnly stable Project knowledge belongs here.",
        },
      ],
    });
    const projectOverview = updated.overviewDocuments?.find(
      (document) => document.scope.type === "project" && document.scope.id === "project-1",
    );

    expect(projectOverview?.content).toContain("Only stable Project knowledge belongs here.");
    expect(projectOverview?.content).toContain("Project convention");
    expect(readFileSync(projectOverview!.path, "utf8")).toBe(projectOverview?.content);
  });

  test("upserts the same topic instead of appending duplicate files", async () => {
    await store.upsertExtractedMemory({
      title: "Build workflow",
      category: "procedure",
      content: "Build and test before committing.",
      keywords: ["build"],
      confidence: 0.8,
      sourceAgentId: "agent-1",
    });
    await store.upsertExtractedMemory({
      title: "Build workflow",
      category: "procedure",
      content: "Build, install, restart, test, and commit.",
      keywords: ["build", "install"],
      confidence: 0.95,
      sourceAgentId: "agent-2",
    });

    const state = await store.getState();
    expect(state.details).toHaveLength(1);
    expect(state.details[0]?.content).toBe("Build, install, restart, test, and commit.");
    expect(state.details[0]?.sourceAgentIds).toEqual(["agent-1", "agent-2"]);
  });

  test("disabling memory preserves files while clear removes them", async () => {
    const detail = await store.upsertExtractedMemory({
      title: "Preference",
      category: "preference",
      content: "Prefer concise answers.",
      keywords: ["concise"],
      confidence: 1,
      sourceAgentId: "agent-1",
    });
    await store.update({ settings: { ...(await store.getState()).settings, enabled: false } });

    expect((await store.getState()).settings.enabled).toBe(false);
    expect(existsSync(detail.path)).toBe(true);

    const cleared = await store.clear();
    expect(cleared.details).toEqual([]);
    expect(existsSync(detail.path)).toBe(false);
  });

  test("persists conversation and scope policies while clearing memory content", async () => {
    const updated = await store.update({
      policyUpdates: [
        {
          target: { type: "project", id: "project-1" },
          enabled: true,
          extractionInstructions: "Remember architecture decisions.",
        },
        {
          target: { type: "conversation", id: "agent-1" },
          enabled: false,
          extractionInstructions: "Remember confirmed conclusions.",
        },
      ],
      scopePolicyUpdates: [
        {
          scope: { type: "global" },
          enabled: true,
          extractionInstructions: "Remember stable preferences.",
        },
        {
          scope: { type: "project", id: "project-1" },
          enabled: false,
          extractionInstructions: "Remember reusable project procedures.",
        },
      ],
    });

    expect(updated.policies).toEqual([
      {
        target: { type: "project", id: "project-1" },
        enabled: true,
        extractionInstructions: "Remember architecture decisions.",
      },
      {
        target: { type: "conversation", id: "agent-1" },
        enabled: false,
        extractionInstructions: "Remember confirmed conclusions.",
      },
    ]);
    expect(updated.scopePolicies).toEqual([
      {
        scope: { type: "global", id: "default" },
        enabled: true,
        extractionInstructions: "Remember stable preferences.",
      },
      {
        scope: { type: "project", id: "project-1" },
        enabled: false,
        extractionInstructions: "Remember reusable project procedures.",
      },
    ]);
    expect((await store.clear()).policies).toEqual(updated.policies);
    expect((await store.getState()).scopePolicies).toEqual(updated.scopePolicies);

    const reloaded = await PaseoMemoryStore.open({
      paseoHome,
      logger: pino({ level: "silent" }),
    });
    expect((await reloaded.getState()).policies).toEqual(updated.policies);
    expect((await reloaded.getState()).scopePolicies).toEqual(updated.scopePolicies);
  });

  test("keeps explicit memory authoritative over later automatic extraction", async () => {
    const explicit = await store.upsertExtractedMemory({
      title: "Answer style",
      category: "preference",
      content: "Always answer in concise Chinese.",
      keywords: ["Chinese", "concise"],
      confidence: 1,
      sourceAgentId: "user",
      origin: "explicit",
    });

    await store.upsertExtractedMemory({
      title: "Answer style",
      category: "preference",
      content: "Answer with long English explanations.",
      keywords: ["English"],
      confidence: 0.9,
      sourceAgentId: "agent-2",
      origin: "automatic",
    });

    const state = await store.getState();
    expect(state.details).toHaveLength(1);
    expect(state.details[0]).toMatchObject({
      id: explicit.id,
      content: "Always answer in concise Chinese.",
      origin: "explicit",
      sourceAgentIds: ["user", "agent-2"],
    });
  });

  test("isolates global memory by the selected user while sharing narrower scopes", async () => {
    const defaultMemory = await store.upsertExtractedMemory({
      title: "Answer language",
      category: "preference",
      content: "Use Chinese.",
      keywords: ["Chinese"],
      confidence: 1,
      sourceAgentId: "agent-1",
    });
    await store.upsertExtractedMemory({
      title: "Shared project rule",
      category: "project",
      content: "Run tests before commit.",
      keywords: ["tests"],
      confidence: 1,
      sourceAgentId: "agent-1",
      scope: { type: "project", id: "project-1" },
    });

    const created = await store.update({
      userOperation: { type: "create", name: "第二位用户" },
    });
    expect(created.users).toHaveLength(2);
    expect(created.users?.find((user) => user.id === created.activeUserId)?.name).toBe(
      "第二位用户",
    );
    expect(created.details.map((detail) => detail.title)).toEqual(["Shared project rule"]);
    expect(created.summary).not.toContain("Answer language");

    const secondMemory = await store.upsertExtractedMemory({
      title: "Answer language",
      category: "preference",
      content: "Use English.",
      keywords: ["English"],
      confidence: 1,
      sourceAgentId: "agent-2",
    });
    expect(secondMemory.scope).toEqual({ type: "global", id: created.activeUserId });

    const selectedDefault = await store.update({
      userOperation: { type: "select", id: "default" },
    });
    expect(selectedDefault.details.map((detail) => detail.id)).toContain(defaultMemory.id);
    expect(selectedDefault.details.map((detail) => detail.id)).not.toContain(secondMemory.id);
    expect(selectedDefault.details.map((detail) => detail.title)).toContain("Shared project rule");
    expect(selectedDefault.summary).toContain("Answer language");
    expect(selectedDefault.summaryPath).toContain("/memory/users/default/summary.md");

    const lateSecondUserMemory = await store.upsertExtractedMemory({
      title: "Captured turn preference",
      category: "preference",
      content: "This turn still belongs to the second user.",
      keywords: ["captured"],
      confidence: 1,
      sourceAgentId: "agent-2",
      scope: { type: "global", id: created.activeUserId },
    });
    expect((await store.getState()).details.map((detail) => detail.id)).not.toContain(
      lateSecondUserMemory.id,
    );
    expect(
      (await store.getDetailsForScopes([{ type: "global", id: created.activeUserId }])).map(
        (detail) => detail.id,
      ),
    ).toContain(lateSecondUserMemory.id);
  });

  test("renames and deletes a global memory user with its files and policy", async () => {
    const created = await store.update({
      userOperation: { type: "create", name: "临时用户" },
      scopePolicyUpdates: [
        {
          scope: { type: "global" },
          enabled: true,
          extractionInstructions: "Only remember stable preferences.",
        },
      ],
    });
    const userId = created.activeUserId!;
    const detail = await store.upsertExtractedMemory({
      title: "Temporary preference",
      category: "preference",
      content: "Temporary content.",
      keywords: [],
      confidence: 1,
      sourceAgentId: "agent-1",
    });
    const renamed = await store.update({
      userOperation: { type: "rename", id: userId, name: "已重命名用户" },
    });
    expect(renamed.users?.find((user) => user.id === userId)?.name).toBe("已重命名用户");

    const deleted = await store.update({
      userOperation: { type: "delete", id: userId },
    });
    expect(deleted.activeUserId).toBe("default");
    expect(deleted.users).toEqual([expect.objectContaining({ id: "default" })]);
    expect(deleted.scopePolicies).not.toContainEqual(
      expect.objectContaining({ scope: { type: "global", id: userId } }),
    );
    expect(existsSync(detail.path)).toBe(false);
  });

  test("does not delete the last global memory user", async () => {
    await expect(
      store.update({ userOperation: { type: "delete", id: "default" } }),
    ).rejects.toThrow("At least one global memory user must remain");
  });

  test("preserves superseded revisions for changed durable facts", async () => {
    const original = await store.upsertExtractedMemory({
      title: "Primary editor",
      category: "fact",
      content: "The user uses Vim.",
      keywords: ["editor"],
      confidence: 0.9,
      sourceAgentId: "agent-1",
    });
    const replacement = await store.upsertExtractedMemory({
      title: "Primary editor",
      category: "fact",
      content: "The user now uses Zed.",
      keywords: ["editor", "Zed"],
      confidence: 0.95,
      sourceAgentId: "agent-2",
    });

    const state = await store.getState();
    expect(state.details).toHaveLength(2);
    expect(state.details.find((detail) => detail.id === original.id)?.status).toBe("superseded");
    expect(state.details.find((detail) => detail.id === replacement.id)).toMatchObject({
      status: "active",
      supersedes: [original.id],
      content: "The user now uses Zed.",
    });
  });

  test("records answer usage and applies user feedback", async () => {
    const detail = await store.upsertExtractedMemory({
      title: "Deployment",
      category: "procedure",
      content: "Build before restarting.",
      keywords: ["build"],
      confidence: 0.9,
      sourceAgentId: "agent-1",
    });

    await store.recordUsage({
      agentId: "agent-2",
      turnId: "turn-1",
      assistantMessageId: "message-1",
      memoryIds: [detail.id],
    });
    await store.update({ feedback: [{ id: detail.id, value: "helpful" }] });
    const updated = await store.update({
      feedback: [{ id: detail.id, value: "outdated" }],
    });

    expect(updated.recentUsages).toEqual([
      expect.objectContaining({
        agentId: "agent-2",
        turnId: "turn-1",
        assistantMessageId: "message-1",
        memoryIds: [detail.id],
      }),
    ]);
    expect(updated.details[0]).toMatchObject({
      useCount: 1,
      helpfulCount: 1,
      status: "expired",
    });
  });

  test("exports and merges memories without overwriting colliding ids", async () => {
    const original = await store.upsertExtractedMemory({
      id: "shared-id",
      title: "Original",
      category: "fact",
      content: "Original content.",
      keywords: [],
      confidence: 1,
      sourceAgentId: "agent-1",
      origin: "explicit",
    });
    const exported = (await store.getState()).exportJson;
    if (!exported) throw new Error("Expected memory export");

    await store.update({
      importJson: exported,
      replaceOnImport: false,
    });

    const state = await store.getState();
    expect(state.details).toHaveLength(2);
    expect(state.details.filter((detail) => detail.content === "Original content.")).toHaveLength(
      2,
    );
    expect(new Set(state.details.map((detail) => detail.id)).size).toBe(2);
    expect(state.details.some((detail) => detail.id === original.id)).toBe(true);
  });

  test("exports only the selected Global, Project, or Assistant memory", async () => {
    await store.upsertExtractedMemory({
      title: "Shared project procedure",
      category: "procedure",
      content: "Run the focused tests.",
      keywords: ["tests"],
      confidence: 1,
      sourceAgentId: "agent-1",
      scopes: [
        { type: "project", id: "project-1" },
        { type: "assistant", id: "assistant-1" },
        { type: "global" },
      ],
    });
    await store.upsertExtractedMemory({
      title: "Other project fact",
      category: "project",
      content: "This belongs to project-2.",
      keywords: [],
      confidence: 1,
      sourceAgentId: "agent-2",
      scope: { type: "project", id: "project-2" },
    });

    const projectSnapshot = await store.getSyncSnapshot({ type: "project", id: "project-1" });
    expect(projectSnapshot.selection).toEqual({ type: "project", id: "project-1" });
    expect(projectSnapshot.users).toEqual([]);
    expect(projectSnapshot.summaries).toEqual([]);
    expect(projectSnapshot.details).toHaveLength(1);
    expect(projectSnapshot.details[0]).toMatchObject({
      title: "Shared project procedure",
      scope: { type: "project", id: "project-1" },
      scopes: [{ type: "project", id: "project-1" }],
    });

    const assistantSnapshot = await store.getSyncSnapshot({
      type: "assistant",
      id: "assistant-1",
    });
    expect(assistantSnapshot.details).toHaveLength(1);
    expect(assistantSnapshot.details[0]?.scopes).toEqual([
      { type: "assistant", id: "assistant-1" },
    ]);

    const globalSnapshot = await store.getSyncSnapshot({ type: "global" });
    expect(globalSnapshot.users).toEqual([
      expect.objectContaining({ id: (await store.getState()).activeUserId }),
    ]);
    expect(globalSnapshot.summaries).toHaveLength(1);
    expect(globalSnapshot.details).toHaveLength(1);
    expect(globalSnapshot.details[0]?.scopes).toEqual([{ type: "global", id: "default" }]);
  });

  test("replaces only the selected Assistant memory during scoped import", async () => {
    await store.upsertExtractedMemory({
      title: "Global only",
      category: "preference",
      content: "Keep the global memory.",
      keywords: [],
      confidence: 1,
      sourceAgentId: "agent-1",
      scope: { type: "global" },
    });
    await store.upsertExtractedMemory({
      title: "Assistant one only",
      category: "procedure",
      content: "Restore assistant one.",
      keywords: [],
      confidence: 1,
      sourceAgentId: "agent-1",
      scope: { type: "assistant", id: "assistant-1" },
    });
    await store.upsertExtractedMemory({
      title: "Assistant two only",
      category: "fact",
      content: "Keep assistant two.",
      keywords: [],
      confidence: 1,
      sourceAgentId: "agent-2",
      scope: { type: "assistant", id: "assistant-2" },
    });
    await store.upsertExtractedMemory({
      title: "Shared global and assistant",
      category: "decision",
      content: "Keep both selected scopes.",
      keywords: [],
      confidence: 1,
      sourceAgentId: "agent-1",
      scopes: [{ type: "global" }, { type: "assistant", id: "assistant-1" }],
    });
    const assistantExport = JSON.stringify(
      await store.getSyncSnapshot({ type: "assistant", id: "assistant-1" }),
    );

    await store.update({
      importJson: assistantExport,
      importSelection: { type: "assistant", id: "assistant-1" },
      replaceOnImport: true,
    });

    const state = await store.getState();
    expect(state.details.map((detail) => detail.title).toSorted()).toEqual([
      "Assistant one only",
      "Assistant two only",
      "Global only",
      "Shared global and assistant",
    ]);
    expect(
      state.details.find((detail) => detail.title === "Shared global and assistant")?.scopes,
    ).toEqual([
      { type: "global", id: "default" },
      { type: "assistant", id: "assistant-1" },
    ]);
    expect(state.details.find((detail) => detail.title === "Assistant two only")?.scopes).toEqual([
      { type: "assistant", id: "assistant-2" },
    ]);
  });

  test("imports a selected Global memory export without deleting Assistant memory", async () => {
    await store.upsertExtractedMemory({
      title: "Existing assistant memory",
      category: "procedure",
      content: "Keep this assistant memory.",
      keywords: [],
      confidence: 1,
      sourceAgentId: "agent-1",
      scope: { type: "assistant", id: "assistant-1" },
    });
    const source = await PaseoMemoryStore.open({
      paseoHome: path.join(paseoHome, "source"),
      logger: pino({ level: "silent" }),
      serverId: "source-host",
    });
    await source.upsertExtractedMemory({
      title: "Imported global memory",
      category: "preference",
      content: "Use concise Chinese.",
      keywords: [],
      confidence: 1,
      sourceAgentId: "agent-source",
      scope: { type: "global" },
    });

    await store.update({
      importJson: JSON.stringify(await source.getSyncSnapshot({ type: "global" })),
      importSelection: { type: "global" },
      replaceOnImport: true,
    });

    const state = await store.getState();
    expect(state.details.map((detail) => detail.title).toSorted()).toEqual([
      "Existing assistant memory",
      "Imported global memory",
    ]);
    expect(
      state.details.find((detail) => detail.title === "Imported global memory")?.scopes,
    ).toEqual([{ type: "global", id: "default" }]);
  });

  test("merges host snapshots idempotently across users and scopes", async () => {
    const source = await PaseoMemoryStore.open({
      paseoHome,
      logger: pino({ level: "silent" }),
      serverId: "host-source",
    });
    await source.upsertExtractedMemory({
      id: "shared-id",
      title: "Project convention",
      category: "project",
      content: "Run focused tests before committing.",
      keywords: ["tests"],
      confidence: 1,
      sourceAgentId: "agent-source",
      scope: { type: "project", id: "project-1" },
    });
    await source.update({ userOperation: { type: "create", name: "同步用户" } });
    const sourceUserId = (await source.getState()).activeUserId!;
    await source.upsertExtractedMemory({
      title: "Answer language",
      category: "preference",
      content: "Prefer concise Chinese.",
      keywords: ["Chinese"],
      confidence: 1,
      sourceAgentId: "agent-source",
      scope: { type: "global", id: sourceUserId },
    });
    await source.update({
      scopePolicyUpdates: [
        {
          scope: { type: "global", id: sourceUserId },
          enabled: true,
          extractionInstructions: "Save stable preferences.",
        },
      ],
    });

    const target = await PaseoMemoryStore.open({
      paseoHome: path.join(paseoHome, "target"),
      logger: pino({ level: "silent" }),
      serverId: "host-target",
    });
    await target.upsertExtractedMemory({
      id: "shared-id",
      title: "Target fact",
      category: "fact",
      content: "Keep target-only memory.",
      keywords: [],
      confidence: 1,
      sourceAgentId: "agent-target",
    });

    const sourceSnapshot = await source.getSyncSnapshot();
    await target.mergeSyncSnapshot(sourceSnapshot);
    const firstMerge = await target.getSyncSnapshot();
    await target.mergeSyncSnapshot(sourceSnapshot);
    const secondMerge = await target.getSyncSnapshot();

    expect(firstMerge.details).toHaveLength(3);
    expect(secondMerge.details).toHaveLength(3);
    expect(secondMerge.users.some((user) => user.name === "同步用户")).toBe(true);
    expect(
      secondMerge.details.find((detail) => detail.title === "Project convention"),
    ).toMatchObject({
      scope: { type: "project", id: "project-1" },
      syncOrigin: { hostId: "host-source", memoryId: "shared-id" },
    });
    expect(
      secondMerge.scopePolicies.some(
        (policy) =>
          policy.scope.type === "global" &&
          policy.scope.id === sourceUserId &&
          policy.extractionInstructions === "Save stable preferences.",
      ),
    ).toBe(true);

    await source.mergeSyncSnapshot(await target.getSyncSnapshot());
    expect((await source.getSyncSnapshot()).details).toHaveLength(3);
    await source.mergeSyncSnapshot(await target.getSyncSnapshot());
    expect((await source.getSyncSnapshot()).details).toHaveLength(3);
  });

  test("encrypts summary and details at rest while returning plaintext state", async () => {
    const detail = await store.upsertExtractedMemory({
      title: "Private preference",
      category: "preference",
      content: "Prefer private local storage.",
      keywords: ["private"],
      confidence: 1,
      sourceAgentId: "user",
      origin: "explicit",
    });
    const encrypted = await store.update({
      settings: { ...(await store.getState()).settings, encryptAtRest: true },
    });

    expect(encrypted.details[0]?.content).toBe("Prefer private local storage.");
    expect(readFileSync(encrypted.summaryPath, "utf8")).toMatch(/^PASEO_MEMORY_ENCRYPTED_V1/);
    expect(readFileSync(detail.path, "utf8")).toMatch(/^PASEO_MEMORY_ENCRYPTED_V1/);

    const decrypted = await store.update({
      settings: { ...encrypted.settings, encryptAtRest: false },
    });
    expect(readFileSync(decrypted.summaryPath, "utf8")).toBe(decrypted.summary);
    expect(readFileSync(detail.path, "utf8")).toBe("Prefer private local storage.");
  });

  test("migrates the previous single-user catalog and summary to the default user", async () => {
    await store.upsertExtractedMemory({
      title: "Legacy global memory",
      category: "preference",
      content: "Keep this legacy preference.",
      keywords: ["legacy"],
      confidence: 1,
      sourceAgentId: "agent-1",
    });
    const memoryPath = path.join(paseoHome, "memory");
    const catalogPath = path.join(memoryPath, "catalog.json");
    const catalog = JSON.parse(readFileSync(catalogPath, "utf8")) as Record<string, unknown>;
    const details = structuredClone(catalog.details) as Array<Record<string, unknown>>;
    for (const detail of details) detail.scope = { type: "global" };
    const legacyDetailsPath = path.join(memoryPath, "details");
    await mkdir(legacyDetailsPath, { recursive: true });
    await writeFile(
      path.join(legacyDetailsPath, path.basename((await store.getState()).details[0]!.path)),
      "Keep this legacy preference.",
    );
    await rm(path.join(memoryPath, "users"), { recursive: true, force: true });
    await writeFile(
      path.join(memoryPath, "summary.md"),
      "# Legacy summary\n\n<!-- paseo:memory-detail-index -->\n\nLegacy index",
    );
    await writeFile(
      catalogPath,
      JSON.stringify({
        version: 2,
        settings: catalog.settings,
        details,
        recentUsages: catalog.recentUsages,
        lastExtractedAt: catalog.lastExtractedAt,
        lastExtractionError: catalog.lastExtractionError,
        lastConsolidatedAt: catalog.lastConsolidatedAt,
        policies: catalog.policies,
        scopePolicies: catalog.scopePolicies,
      }),
    );

    const migrated = await (
      await PaseoMemoryStore.open({
        paseoHome,
        logger: pino({ level: "silent" }),
      })
    ).getState();
    expect(migrated.activeUserId).toBe("default");
    expect(migrated.users).toEqual([expect.objectContaining({ id: "default", name: "默认用户" })]);
    expect(migrated.details[0]?.scope).toEqual({ type: "global", id: "default" });
    expect(migrated.summary).toContain("# Legacy summary");
    expect(migrated.summaryPath).toContain("/memory/users/default/summary.md");
    expect(JSON.parse(readFileSync(catalogPath, "utf8"))).toMatchObject({ version: 4 });
  });

  test("migrates a version 1 catalog without losing memory", async () => {
    const detail = await store.upsertExtractedMemory({
      title: "Migrated memory",
      category: "fact",
      content: "This survives migration.",
      keywords: ["migration"],
      confidence: 1,
      sourceAgentId: "agent-1",
    });
    const catalogPath = path.join(paseoHome, "memory", "catalog.json");
    const catalog = JSON.parse(readFileSync(catalogPath, "utf8")) as Record<string, unknown>;
    await writeFile(
      catalogPath,
      JSON.stringify({
        version: 1,
        settings: catalog.settings,
        details: catalog.details,
        lastExtractedAt: catalog.lastExtractedAt,
        lastExtractionError: catalog.lastExtractionError,
      }),
    );

    const migratedStore = await PaseoMemoryStore.open({
      paseoHome,
      logger: pino({ level: "silent" }),
    });
    const migrated = await migratedStore.getState();

    expect(migrated.details).toHaveLength(1);
    expect(migrated.details[0]).toMatchObject({
      id: detail.id,
      content: "This survives migration.",
      scope: { type: "global", id: "default" },
      origin: "automatic",
      status: "active",
    });
    expect(migrated.users).toEqual([expect.objectContaining({ id: "default", name: "默认用户" })]);
    expect(migrated.activeUserId).toBe("default");
    expect(JSON.parse(readFileSync(catalogPath, "utf8"))).toMatchObject({ version: 4 });
  });
});
