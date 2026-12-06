import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import React from "react";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const source = ts.createSourceFile(
  "agent-panel.tsx",
  readFileSync(new URL("./agent-panel.tsx", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);

function evaluate<T>(name: string, context: Record<string, unknown> = {}): T {
  const declaration = source.statements.find(
    (node): node is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(node) && node.name?.text === name,
  );
  if (!declaration) throw new Error(`Missing function ${name}`);
  return runInNewContext(
    ts.transpile(`(${declaration.getText(source)})`, {
      target: ts.ScriptTarget.ESNext,
      jsx: ts.JsxEmit.React,
    }),
    { React, ...context },
  ) as T;
}

describe("agent panel integration", () => {
  it("keeps pane, sheet, active embeds, and preview embeds semantically distinct", () => {
    const clearsAttention =
      evaluate<(surface: object, focused: boolean) => boolean>("surfaceClearsAttention");
    const showsComposer = evaluate<(surface: object) => boolean>("surfaceShowsComposer");
    const showsTrack = evaluate<(surface: object, active: boolean) => boolean>("surfaceShowsTrack");
    const pane = { kind: "pane", host: "pane" };
    const sheet = { kind: "pane", host: "sheet" };
    const preview = { kind: "embed", isActive: true, composer: null };
    const embed = {
      kind: "embed",
      isActive: true,
      composer: { inputMode: "message" },
    };
    expect(showsComposer(pane)).toBe(true);
    expect(showsComposer(sheet)).toBe(false);
    expect(showsComposer(preview)).toBe(false);
    expect(showsComposer(embed)).toBe(true);
    expect(clearsAttention(preview, true)).toBe(false);
    expect(clearsAttention(embed, false)).toBe(true);
    expect(clearsAttention({ ...embed, isActive: false }, true)).toBe(false);
    expect(clearsAttention(pane, false)).toBe(false);
    expect(showsTrack(pane, true)).toBe(true);
    expect(showsTrack(embed, true)).toBe(false);
    expect(showsTrack(pane, false)).toBe(false);
  });

  it("passes one editing session through the canonical command provider", () => {
    const wrap = evaluate<(props: object) => React.ReactElement<Record<string, unknown>>>(
      "wrapAgentCommandProvider",
      {
        AgentCommandsProvider: "agent-commands",
      },
    );
    const session = { id: "editing-1" };
    const child = React.createElement("child");
    const result = wrap({
      enabled: true,
      serverId: "host",
      agentId: "agent",
      editingSession: session,
      children: child,
    });
    expect(result.props).toMatchObject({
      enabled: true,
      editingSession: session,
      serverId: "host",
      agentId: "agent",
    });
    expect(result.props.children).toBe(child);
  });

  it("keeps fullscreen layout in the composer dock inside the drop and dismissal scopes", () => {
    type Element = React.ReactElement<{
      children?: Element;
      fullscreen?: boolean;
      disabled?: boolean;
    }>;
    const surface = evaluate<(props: object) => Element>("ChatSurface", {
      OverlayDismissalScope: "dismissal",
      ChatColumnRailSurface: "rail",
      FileDropZone: "drop",
      ComposerDock: "dock",
      styles: { container: {} },
    });
    const result = surface({
      serverId: "host",
      disabled: true,
      fullscreen: true,
      children: [],
    });
    expect(result.type).toBe("dismissal");
    const rail = result.props.children!;
    expect(rail.type).toBe("rail");
    const drop = rail.props.children!;
    expect(drop.type).toBe("drop");
    expect(drop.props.disabled).toBe(true);
    const dock = drop.props.children!;
    expect(dock.type).toBe("dock");
    expect(dock.props.fullscreen).toBe(true);
  });

  it("forwards assistant and team identity with canonical composer text and editing contracts", () => {
    const renderComposer = evaluate<
      (props: object) => React.ReactElement<{
        children: React.ReactElement<Record<string, unknown>>;
      }>
    >("AgentComposer", {
      useIsCompactFormFactor: () => false,
      useContainerWidthBelow: () => ({ onLayout: () => {}, isBelow: false }),
      COMPACT_CONTENT_WIDTH: 700,
      isNative: false,
      hasSoftwareKeyboard: false,
      View: "view",
      Composer: "composer",
      animatedStaticStyles: { inputAreaWrapper: {} },
    });
    const textSource = { getSnapshot: () => "draft" };
    const editingSession = { id: "editing-1" };
    const result = renderComposer({
      agentId: "agent",
      serverId: "host",
      assistantId: "assistant",
      teamId: "team",
      editingSession,
      agentInputDraft: { textSource, attachmentFocusRequestId: 1 },
    });
    expect(result.props.children.props).toMatchObject({
      agentId: "agent",
      assistantId: "assistant",
      teamId: "team",
      textSource,
      editingSession,
      blurOnSubmit: false,
    });
    expect(result.props.children.props).not.toHaveProperty("value");
  });

  it("retains sharing and replica wait normalization without duplicate legacy handlers", () => {
    const text = source.text;
    expect(text).toContain("<AgentShareControl");
    let shareRequiresAgent = false;
    function visit(node: ts.Node): void {
      if (
        ts.isConditionalExpression(node) &&
        node.condition.getText(source) === "!draft" &&
        node.whenTrue.getText(source).includes("<AgentShareControl")
      ) {
        shareRequiresAgent = true;
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    expect(shareRequiresAgent).toBe(true);
    expect(text.match(/const handleCreated =/g)).toHaveLength(1);
    expect(text.match(/withReplicaWaitState\(/g)).toHaveLength(2);
    expect(text).not.toContain("ActiveAgentComposer");
    expect(text).not.toContain("WorkspaceDraftAgentTab");
  });
});
