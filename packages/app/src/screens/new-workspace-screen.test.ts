import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { hasCurrentModel } from "@/provider-settings/internal/current-model-selection";

const source = readFileSync(new URL("./new-workspace-screen.tsx", import.meta.url), "utf8");
const parsed = ts.createSourceFile(
  "screen.tsx",
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);

function loadFunctions(names: string[], bindings: Record<string, unknown> = {}) {
  const selected = parsed.statements.filter((statement) => {
    if (ts.isFunctionDeclaration(statement)) return names.includes(statement.name?.text ?? "");
    if (!ts.isVariableStatement(statement)) return false;
    return statement.declarationList.declarations.some(
      (declaration) => ts.isIdentifier(declaration.name) && names.includes(declaration.name.text),
    );
  });
  const code = ts.transpileModule(
    `${selected.map((statement) => statement.getText(parsed)).join("\n")}\n({ ${names.join(", ")} })`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
  ).outputText;
  return runInNewContext(code, { hasCurrentModel, ...bindings });
}

const composerState = {
  selectedProvider: "claude",
  allProviderEntries: [
    {
      provider: "claude",
      status: "ready",
      enabled: true,
      source: "builtin",
      models: [{ provider: "claude", id: "model", label: "Model" }],
    },
  ],
  effectiveModeId: "plan",
  effectiveModelId: "model",
  effectiveThinkingOptionId: "high",
  providerOptions: { sandbox: "workspace-write" },
  selectedSystemPrompt: "Keep the selected system prompt",
  metadata: { origin: "new-workspace" },
};
const assistantSelection = { assistantId: "assistant-a", teamId: "team-a" };

describe("new workspace screen integration", () => {
  it.each([
    { provider: "claude", source: "builtin", models: [], selected: "", launches: true },
    { provider: "custom-cli", source: "custom", models: [], selected: "", launches: true },
    { provider: "claude", status: "loading", models: [], selected: "", launches: false },
    { provider: "claude", status: "error", models: [], selected: "", launches: false },
    { provider: "claude", models: [], selected: "stale", launches: false },
    { provider: "claude", models: undefined, selected: "", launches: false },
    { provider: "ark-daily-codex", models: [], selected: "", launches: false },
    { provider: "ark-daily-codex", models: [], selected: "stale", launches: false },
    { provider: "ark-daily-codex", models: undefined, selected: "", launches: false },
    { provider: "ark-daily-codex", models: ["one"], selected: "incompatible", launches: false },
    { provider: "ark-daily-codex", models: ["one", "two"], selected: "two", launches: true },
    { provider: "missing", models: ["one"], selected: "one", launches: false },
  ])(
    "validates current catalog $provider/$selected before launch ($launches)",
    async ({
      provider,
      source: providerSource = "custom",
      status = "ready",
      models,
      selected,
      launches,
    }) => {
      const ensureWorkspace = vi.fn(async (_input: { agent: unknown }) => ({
        agent: { id: "agent" },
      }));
      const clearConsumedDraft = vi.fn();
      const { createWorkspaceChatAgent } = loadFunctions(["createWorkspaceChatAgent"], {
        captureWorkspaceDraftCleanup: () => clearConsumedDraft,
        resolveComposerAttachmentSubmitFormat: () => "markdown",
        splitComposerAttachmentsForSubmit: () => ({ images: [], attachments: [] }),
        getWorkspaceNamingAttachments: () => [],
      });
      const input = {
        payload: { cwd: "/project", text: "Task", attachments: [] },
        composerState: {
          ...composerState,
          selectedProvider: provider,
          effectiveModelId: selected,
          allProviderEntries:
            provider === "missing"
              ? []
              : [
                  {
                    provider,
                    source: providerSource,
                    status,
                    enabled: true,
                    models: models?.map((id) => ({ provider, id, label: id })),
                  },
                ],
        },
        assistantSelection,
        ensureWorkspace,
        serverId: "host",
        draftId: "draft",
        clearDraft: vi.fn(),
        labels: { selectModel: "Select a current model" },
      };
      if (launches) {
        await expect(createWorkspaceChatAgent(input)).resolves.toBe("background");
        expect(ensureWorkspace).toHaveBeenCalledTimes(1);
        expect(ensureWorkspace.mock.calls[0]?.[0]).toMatchObject({
          agent: { config: { provider, model: selected || undefined } },
        });
      } else {
        await expect(createWorkspaceChatAgent(input)).rejects.toThrow("Select a current model");
        expect(ensureWorkspace).not.toHaveBeenCalled();
        expect(clearConsumedDraft).not.toHaveBeenCalled();
      }
    },
  );

  it("hands provider options, system prompt and assistant/team to the workspace draft", () => {
    const { buildWorkspaceDraftSetupFromComposer } = loadFunctions([
      "buildWorkspaceDraftSetupFromComposer",
    ]);
    expect(
      buildWorkspaceDraftSetupFromComposer({
        cwd: "/project",
        provider: "claude",
        composerState,
        assistantSelection,
      }),
    ).toEqual({
      provider: "claude",
      cwd: "/project",
      modeId: "plan",
      model: "model",
      thinkingOptionId: "high",
      providerOptions: composerState.providerOptions,
      systemPrompt: composerState.selectedSystemPrompt,
      ...assistantSelection,
    });
  });

  it("seeds forked drafts with provider options and system prompt", () => {
    const { buildComposerConfig } = loadFunctions([
      "buildComposerInitialValues",
      "buildComposerConfig",
    ]);
    const config = buildComposerConfig({
      serverId: "host",
      workspaceDirectory: null,
      sourceDirectory: "/project",
      initialSetup: {
        provider: "claude",
        modeId: "plan",
        model: "model",
        thinkingOptionId: "high",
        providerOptions: composerState.providerOptions,
        systemPrompt: composerState.selectedSystemPrompt,
      },
    });
    expect(config.initialProviderOptions).toEqual(composerState.providerOptions);
    expect(config.initialValues.systemPrompt).toBe(composerState.selectedSystemPrompt);
    expect(config.lockedWorkingDir).toBe("/project");
  });

  it("deduplicates pending submits for the same host and creation identity", async () => {
    let complete!: (value: string) => void;
    const createWorkspaceChatAgent = vi.fn(
      () => new Promise<string>((resolve) => (complete = resolve)),
    );
    const { runCreateChatAgent } = loadFunctions(
      ["pendingWorkspaceSubmissions", "runCreateChatAgent"],
      { createWorkspaceChatAgent },
    );
    const input = { serverId: "host", draftId: "draft" };
    const first = runCreateChatAgent(input);
    const duplicate = runCreateChatAgent(input);
    expect(duplicate).toBe(first);
    await Promise.resolve();
    expect(createWorkspaceChatAgent).toHaveBeenCalledTimes(1);
    complete("background");
    await first;
    const retry = runCreateChatAgent(input);
    expect(retry).not.toBe(first);
    await Promise.resolve();
    complete("background");
    await retry;
  });

  it("releases failed submissions so they can be retried", async () => {
    const createWorkspaceChatAgent = vi
      .fn()
      .mockRejectedValueOnce(new Error("host disconnected"))
      .mockResolvedValueOnce("background");
    const { runCreateChatAgent } = loadFunctions(
      ["pendingWorkspaceSubmissions", "runCreateChatAgent"],
      { createWorkspaceChatAgent },
    );
    const input = { serverId: "host", draftId: "draft" };
    await expect(runCreateChatAgent(input)).rejects.toThrow("host disconnected");
    await expect(runCreateChatAgent(input)).resolves.toBe("background");
    expect(createWorkspaceChatAgent).toHaveBeenCalledTimes(2);
  });

  it("creates the first agent with assistant/team and the current composer config", async () => {
    const clearConsumedDraft = vi.fn();
    const captureWorkspaceDraftCleanup = vi.fn(() => clearConsumedDraft);
    const ensureWorkspace = vi.fn(async (_input: { agent: unknown }) => ({
      workspace: { id: "workspace", workspaceDirectory: "/worktree" },
      agent: { id: "agent" },
    }));
    const { createWorkspaceChatAgent } = loadFunctions(["createWorkspaceChatAgent"], {
      captureWorkspaceDraftCleanup,
      resolveComposerAttachmentSubmitFormat: () => "markdown",
      splitComposerAttachmentsForSubmit: () => ({ images: [], attachments: [] }),
      getWorkspaceNamingAttachments: () => [],
    });
    const input = {
      payload: { cwd: "/project", text: "Task", attachments: [] },
      composerState,
      assistantSelection,
      ensureWorkspace,
      serverId: "host",
      draftId: "draft",
      draftKey: "key",
      clearDraft: vi.fn(),
      labels: {},
    };
    await expect(createWorkspaceChatAgent(input)).resolves.toBe("background");
    expect(ensureWorkspace.mock.calls[0]?.[0]).toMatchObject({
      agent: {
        config: {
          provider: "claude",
          cwd: "/project",
          providerOptions: composerState.providerOptions,
          systemPrompt: composerState.selectedSystemPrompt,
        },
        ...assistantSelection,
        initialPrompt: "Task",
        clientMessageId: "draft:initial-message",
      },
    });
    expect(captureWorkspaceDraftCleanup).toHaveBeenCalledWith(input);
    expect(clearConsumedDraft).toHaveBeenCalledTimes(1);
  });

  it("does not consume a draft when background agent startup fails", async () => {
    const clearConsumedDraft = vi.fn();
    const { createWorkspaceChatAgent } = loadFunctions(["createWorkspaceChatAgent"], {
      captureWorkspaceDraftCleanup: () => clearConsumedDraft,
      resolveComposerAttachmentSubmitFormat: () => "markdown",
      splitComposerAttachmentsForSubmit: () => ({ images: [], attachments: [] }),
      getWorkspaceNamingAttachments: () => [],
    });
    await expect(
      createWorkspaceChatAgent({
        payload: { cwd: "/project", text: "Task", attachments: [] },
        composerState,
        assistantSelection,
        ensureWorkspace: async () => {
          throw new Error("startup failed");
        },
        serverId: "host",
        draftId: "draft",
        clearDraft: vi.fn(),
        labels: {},
      }),
    ).rejects.toThrow("startup failed");
    expect(clearConsumedDraft).not.toHaveBeenCalled();
  });

  it("hands the selected assistant/team and fork cwd to the foreground draft", async () => {
    const submitWorkspaceDraft = vi.fn(() => "navigated");
    const acceptWorkspaceSnapshots = vi.fn();
    const clearConsumedDraft = vi.fn();
    const remapDraftCwdToWorkspace = vi.fn(() => "/worktree/subdirectory");
    const { createWorkspaceChatAgent } = loadFunctions(
      [
        "createWorkspaceChatAgent",
        "buildWorkspaceDraftSetupForCreatedWorkspace",
        "buildWorkspaceDraftSetupFromComposer",
      ],
      {
        captureWorkspaceDraftCleanup: () => clearConsumedDraft,
        resolveComposerAttachmentSubmitFormat: () => "markdown",
        splitComposerAttachmentsForSubmit: () => ({ images: [], attachments: [] }),
        getWorkspaceNamingAttachments: () => [],
        normalizeWorkspaceDescriptor: (workspace: unknown) => workspace,
        getHostRuntimeStore: () => ({ acceptWorkspaceSnapshots }),
        remapDraftCwdToWorkspace,
        submitWorkspaceDraft,
      },
    );
    const workspace = { id: "workspace", workspaceDirectory: "/worktree" };
    const outcome = await createWorkspaceChatAgent({
      payload: { cwd: "/project/subdirectory", text: "Task", attachments: [] },
      composerState,
      assistantSelection,
      forkDraftSetup: {
        setup: { cwd: "/project/subdirectory" },
        sourceDirectory: "/project",
      },
      ensureWorkspace: async (input: {
        onEvent: (snapshot: { workspace: typeof workspace }) => void;
      }) => {
        input.onEvent({ workspace });
        return { workspace, agent: { id: "agent" } };
      },
      serverId: "host",
      draftId: "draft",
      draftKey: "key",
      clearDraft: vi.fn(),
      labels: {},
      isStillOnCreateScreen: () => true,
    });
    expect(outcome).toBe("navigated");
    expect(acceptWorkspaceSnapshots).toHaveBeenCalledTimes(1);
    expect(submitWorkspaceDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        initialSetup: expect.objectContaining({
          cwd: "/worktree/subdirectory",
          providerOptions: composerState.providerOptions,
          systemPrompt: composerState.selectedSystemPrompt,
          ...assistantSelection,
        }),
        agentCreation: expect.objectContaining({ result: expect.anything() }),
      }),
    );
    expect(remapDraftCwdToWorkspace).toHaveBeenCalledWith({
      cwd: "/project/subdirectory",
      sourceDirectory: "/project",
      workspaceDirectory: "/worktree",
    });
    expect(clearConsumedDraft).not.toHaveBeenCalled();
  });

  it("retains profile defaults and assistant/team controls on the canonical composer", () => {
    const imports = parsed.statements.filter(ts.isImportDeclaration);
    expect(
      imports.some(
        (statement) =>
          ts.isStringLiteral(statement.moduleSpecifier) &&
          statement.moduleSpecifier.text === "@/agent-profiles/defaults/use-profile-default-draft",
      ),
    ).toBe(true);
    const composerProps: Set<string>[] = [];
    function visit(node: ts.Node) {
      if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(parsed) === "Composer") {
        composerProps.push(
          new Set(
            node.attributes.properties
              .filter(ts.isJsxAttribute)
              .map((attribute) => attribute.name.getText(parsed)),
          ),
        );
      }
      ts.forEachChild(node, visit);
    }
    visit(parsed);
    const chat = composerProps.find((props) => props.has("assistantId"));
    expect(chat).toBeDefined();
    for (const prop of [
      "textSource",
      "getDraftRevision",
      "editingSession",
      "commandDraft",
      "assistantId",
      "onAssistantSelect",
      "teamId",
      "onTeamSelect",
    ]) {
      expect(chat?.has(prop), prop).toBe(true);
    }
    expect(chat?.has("value")).toBe(false);
    expect(chat?.has("commandDraftConfig")).toBe(false);
    expect(source).toContain("<NewWorkspaceLayout");
    expect(source).not.toContain("function useNewWorkspaceFormStack");
  });
});
