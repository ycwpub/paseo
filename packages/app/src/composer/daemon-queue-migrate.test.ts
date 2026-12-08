import { describe, expect, it, vi } from "vitest";
import type { AgentAttachment, Assistant } from "@getpaseo/protocol/messages";
import type { AttachmentMetadata } from "@/attachments/types";
import {
  buildFrozenQueuedPrompt,
  migrateLocalQueueItemsToDaemon,
  resolveFrozenQueuedResources,
  type LocalQueuedItemForMigration,
} from "@/composer/daemon-queue-migrate";
import type { DaemonEnqueuePort } from "@/composer/daemon-queue-enqueue";
import { MigrationLedger, type QueuedInputHostIdentity } from "@/composer/queued-input-ownership";

const host: QueuedInputHostIdentity = { serverId: "server-a", connectionGeneration: "gen-1" };

function imageMetadata(id: string): AttachmentMetadata {
  return { id, mimeType: "image/png", storageType: "web-indexeddb", storageKey: id, createdAt: 1 };
}

const chatHistoryText: AgentAttachment = {
  type: "text",
  mimeType: "text/plain",
  text: "prior turn",
  contextKind: "chat_history",
};

const uploadedFile: AgentAttachment = {
  type: "uploaded_file",
  mimeType: "text/plain",
  id: "file-1",
  fileName: "notes.txt",
  path: "/tmp/notes.txt",
  size: 3,
};

describe("buildFrozenQueuedPrompt", () => {
  it("returns the trimmed text when there are no images or attachments", () => {
    expect(buildFrozenQueuedPrompt({ text: "  hello  ", images: [], attachments: [] })).toBe(
      "hello",
    );
  });

  it("builds content blocks with chat-history first, then text, images, then other attachments", () => {
    const prompt = buildFrozenQueuedPrompt({
      text: "hello",
      images: [{ data: "img-data", mimeType: "image/png" }],
      attachments: [uploadedFile, chatHistoryText],
    });
    expect(prompt).toEqual([
      chatHistoryText,
      { type: "text", text: "hello" },
      { type: "image", data: "img-data", mimeType: "image/png" },
      uploadedFile,
    ]);
  });

  it("omits the text block when the normalized text is empty", () => {
    const prompt = buildFrozenQueuedPrompt({
      text: "   ",
      images: [],
      attachments: [uploadedFile],
    });
    expect(prompt).toEqual([uploadedFile]);
  });
});

const allEnabledAssistant: Pick<Assistant, "resourceSelection"> = {
  resourceSelection: {
    mode: "all-enabled",
    selectedMcpServerIds: [],
    selectedSkillIds: [],
  },
};

describe("resolveFrozenQueuedResources", () => {
  it("uses the item's explicit selections when present", () => {
    const item: LocalQueuedItemForMigration = {
      id: "msg-1",
      text: "hello",
      attachments: [],
      selectedMcpServerIds: ["mcp-a"],
      selectedSkillIds: ["skill-a"],
    };
    expect(
      resolveFrozenQueuedResources(item, {
        assistant: allEnabledAssistant,
        selectableMcpServerIds: ["mcp-a", "mcp-b"],
        selectableSkillIds: ["skill-a", "skill-b"],
      }),
    ).toEqual({ selectedMcpServerIds: ["mcp-a"], selectedSkillIds: ["skill-a"] });
  });

  it("resolves from the assistant when the item has no explicit selections", () => {
    const item: LocalQueuedItemForMigration = { id: "msg-1", text: "hello", attachments: [] };
    expect(
      resolveFrozenQueuedResources(item, {
        assistant: allEnabledAssistant,
        selectableMcpServerIds: ["mcp-a", "mcp-b"],
        selectableSkillIds: ["skill-a"],
      }),
    ).toEqual({ selectedMcpServerIds: ["mcp-a", "mcp-b"], selectedSkillIds: ["skill-a"] });
  });

  it("filters unavailable custom resources from the assistant", () => {
    const item: LocalQueuedItemForMigration = { id: "msg-1", text: "hello", attachments: [] };
    const assistant: Pick<Assistant, "resourceSelection"> = {
      resourceSelection: {
        mode: "custom",
        selectedMcpServerIds: ["mcp-a", "gone-mcp"],
        selectedSkillIds: ["skill-b", "gone-skill"],
      },
    };
    expect(
      resolveFrozenQueuedResources(item, {
        assistant,
        selectableMcpServerIds: ["mcp-a", "mcp-b"],
        selectableSkillIds: ["skill-a", "skill-b"],
      }),
    ).toEqual({ selectedMcpServerIds: ["mcp-a"], selectedSkillIds: ["skill-b"] });
  });
});

function createClient(overrides: Partial<DaemonEnqueuePort> = {}): DaemonEnqueuePort & {
  enqueue: ReturnType<typeof vi.fn>;
  reconcile: ReturnType<typeof vi.fn>;
} {
  const enqueue = vi.fn();
  const reconcile = vi.fn();
  return {
    enqueue,
    reconcile,
    enqueueQueuedInput: enqueue,
    reconcileQueuedInput: reconcile,
    ...overrides,
  };
}

const encodeImages = vi.fn(async (images: AttachmentMetadata[]) =>
  images.map((image) => ({ data: `data:${image.id}`, mimeType: image.mimeType })),
);

const resolveResources = (item: LocalQueuedItemForMigration) => ({
  selectedMcpServerIds: item.selectedMcpServerIds ?? ["mcp-default"],
  selectedSkillIds: item.selectedSkillIds ?? [],
});

describe("migrateLocalQueueItemsToDaemon", () => {
  it("migrates each provably-undelivered item once via its stable original id", async () => {
    const client = createClient();
    client.enqueue.mockResolvedValue({
      record: {
        inputId: "msg-1",
        agentId: "agent",
        revision: 1,
        status: "queued",
        prompt: "one",
        resources: resolveResources({ id: "msg-1", text: "one", attachments: [] }),
      },
    });
    const ledger = new MigrationLedger();

    const result = await migrateLocalQueueItemsToDaemon({
      client,
      agentId: "agent",
      host,
      ledger,
      items: [{ id: "msg-1", text: "one", attachments: [] }],
      encodeImages,
      resolveResources,
    });

    expect(client.enqueue).toHaveBeenCalledTimes(1);
    expect(client.enqueue).toHaveBeenCalledWith("agent", {
      inputId: "msg-1",
      prompt: "one",
      resources: { selectedMcpServerIds: ["mcp-default"], selectedSkillIds: [] },
    });
    expect(result).toEqual({ migrated: 1, skipped: 0, migratedIds: ["msg-1"] });
    expect(ledger.reconcile("msg-1")).toMatchObject({ state: "accepted" });
  });

  it("skips items already daemon-owned so a lost reply can never double-send", async () => {
    const client = createClient();
    const ledger = new MigrationLedger();
    ledger.recordIntent({ localMessageId: "msg-1", inputId: "msg-1", host, revision: 1 });

    const result = await migrateLocalQueueItemsToDaemon({
      client,
      agentId: "agent",
      host,
      ledger,
      items: [{ id: "msg-1", text: "one", attachments: [] }],
      encodeImages,
      resolveResources,
    });

    expect(client.enqueue).not.toHaveBeenCalled();
    expect(result).toEqual({ migrated: 0, skipped: 1, migratedIds: [] });
  });

  it("reports the accepted ids so the caller can drop them from the local queue", async () => {
    const client = createClient();
    client.enqueue.mockResolvedValue({
      record: {
        inputId: "msg-1",
        agentId: "agent",
        revision: 1,
        status: "queued",
        prompt: "one",
        resources: { selectedMcpServerIds: [], selectedSkillIds: [] },
      },
    });
    const ledger = new MigrationLedger();

    const result = await migrateLocalQueueItemsToDaemon({
      client,
      agentId: "agent",
      host,
      ledger,
      items: [{ id: "msg-1", text: "one", attachments: [] }],
      encodeImages,
      resolveResources,
    });

    expect(result.migratedIds).toEqual(["msg-1"]);
  });

  it("freezes the prompt with encoded images and attachments", async () => {
    const client = createClient();
    client.enqueue.mockResolvedValue({
      record: {
        inputId: "msg-2",
        agentId: "agent",
        revision: 1,
        status: "queued",
        prompt: "two",
        resources: { selectedMcpServerIds: [], selectedSkillIds: [] },
      },
    });
    const ledger = new MigrationLedger();

    const item: LocalQueuedItemForMigration = {
      id: "msg-2",
      text: "look",
      attachments: [{ kind: "image", metadata: imageMetadata("img-1") }],
    };

    await migrateLocalQueueItemsToDaemon({
      client,
      agentId: "agent",
      host,
      ledger,
      items: [item],
      encodeImages,
      resolveResources,
    });

    expect(encodeImages).toHaveBeenCalledWith([imageMetadata("img-1")]);
    expect(client.enqueue).toHaveBeenCalledWith("agent", {
      inputId: "msg-2",
      prompt: [
        { type: "text", text: "look" },
        { type: "image", data: "data:img-1", mimeType: "image/png" },
      ],
      resources: { selectedMcpServerIds: ["mcp-default"], selectedSkillIds: [] },
    });
  });
});
