import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { LarkSubstituteModeStore } from "./lark-substitute-mode-store.js";
import { bindWorkbenchConversation } from "./lark-workbench-bindings.js";
import { getLarkAudienceRuleTree } from "@getpaseo/protocol/channel/lark/rule-tree";

it("creates one real managed substitute mode, preserves template and disables history scans", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "workbench-binding-"));
  try {
    const modes = await LarkSubstituteModeStore.open(home);
    const template = await modes.create(
      {
        name: "Template",
        botId: "",
        enabled: true,
        disclosure: { enabled: true, prompt: "AI" },
        target: { kind: "workspace", provider: "codex", cwd: home, workspaceId: null },
      } as Parameters<typeof modes.create>[0],
      new Date().toISOString(),
    );
    const settings = {
      projectId: "p",
      substituteModeId: template.id,
      substitute: { enabled: true, sendMode: "review" as const },
    };
    const input = {
      accountId: "account",
      chatId: "10",
      settings,
      modes,
      target: {
        kind: "workspace" as const,
        provider: "codex",
        cwd: home,
        projectId: "p",
        workspaceId: null,
      },
    };
    const first = await bindWorkbenchConversation(input);
    const second = await bindWorkbenchConversation({ ...input, settings: first });
    expect(first.substituteModeId).toBe(second.substituteModeId);
    expect(modes.list()).toHaveLength(2);
    expect(modes.get(first.substituteModeId!)!).toMatchObject({
      readIdentity: { type: "user", accountId: "account" },
      replyIdentity: { type: "user", accountId: "account" },
      sendMode: "review",
      privateScan: { enabled: false },
      groupScan: { enabled: false },
      target: { projectId: "p" },
    });
    expect(
      JSON.stringify(getLarkAudienceRuleTree(modes.get(first.substituteModeId!)!, "allow")),
    ).toContain("value ==");
    expect(modes.get(template.id)?.name).toBe("Template");
    await bindWorkbenchConversation({
      ...input,
      settings: { ...first, substitute: { enabled: false } },
    });
    expect(modes.get(first.substituteModeId!)?.enabled).toBe(false);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
