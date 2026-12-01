// @vitest-environment jsdom
import React from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { WorkspaceComposerAttachment } from "@/attachments/types";
import {
  buildWorkspaceAttachmentScopeKey,
  resetWorkspaceAttachmentsStore,
  useWorkspaceAttachmentsStore,
} from "@/attachments/workspace-attachments-store";
import { composerWorkspaceAttachment } from "@/composer/attachments/workspace";
import { splitComposerAttachmentsForSubmit } from "@/composer/attachments/submit";
import {
  getAttachmentKey,
  removeSentContextAttachments,
  removeWorkspaceAttachmentsMatching,
} from "@/composer/attachments/scoped-workspace-cleanup";
import { previewFeedbackScope } from "./html-selection-bridge";
import { usePreviewComposerAttachments } from "./preview-composer-attachments";

vi.mock("@/review/store", () => ({ useClearReviewDraft: () => vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.stubGlobal("React", React);
afterEach(() => {
  cleanup();
  resetWorkspaceAttachmentsStore();
});

const scopeA = previewFeedbackScope("host-a", "session-a");
const scopeB = previewFeedbackScope("host-a", "session-b");
const scopeForeign = previewFeedbackScope("host-b", "session-a");
const workspaceA = buildWorkspaceAttachmentScopeKey({
  serverId: "host-a",
  workspaceId: "workspace-a",
  cwd: "/workspace",
});
const workspaceB = buildWorkspaceAttachmentScopeKey({
  serverId: "host-a",
  workspaceId: "workspace-b",
  cwd: "/workspace",
});
const workspaceForeign = buildWorkspaceAttachmentScopeKey({
  serverId: "host-b",
  workspaceId: "workspace-a",
  cwd: "/workspace",
});
function annotation(): WorkspaceComposerAttachment {
  return {
    kind: "browser_element",
    attachment: {
      url: "/workspace/mockup.html",
      selector: "#target",
      tag: "button",
      text: "Same element",
      outerHTML: "<button id='target'>Same element</button>",
      computedStyles: {},
      boundingRect: { x: 0, y: 0, width: 1, height: 1 },
      reactSource: null,
      parentChain: [],
      children: [],
      comment: "Same feedback",
      formatted: "Same element and feedback",
    },
  };
}
function seed() {
  for (const scopeKey of [scopeA, scopeB, scopeForeign, workspaceA, workspaceB, workspaceForeign]) {
    useWorkspaceAttachmentsStore.getState().setWorkspaceAttachments({
      scopeKey,
      attachments: [annotation()],
    });
  }
}
function useBinding() {
  const attachments = usePreviewComposerAttachments([workspaceA], "host-a", "session-a");
  return composerWorkspaceAttachment.useBinding({
    normalAttachments: [],
    workspaceAttachments: attachments,
  });
}
function expectIndependentScopes() {
  for (const scope of [scopeB, scopeForeign, workspaceB, workspaceForeign]) {
    expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope[scope]).toHaveLength(1);
  }
}
it("removes only the selected annotation owner through the real composer binding", () => {
  seed();
  const { result } = renderHook(useBinding);
  act(() => {
    result.current.removeAttachment({
      selectedAttachments: result.current.selectedAttachments,
      index: 1,
    });
  });
  expectIndependentScopes();
  expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeA]).toBeUndefined();
  expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope[workspaceA]).toHaveLength(1);
});
it.each(["queued", "submitted"] as const)(
  "retains owners in a serialized %s submit snapshot and preserves independent scopes",
  (status) => {
    seed();
    const { result } = renderHook(useBinding);
    const outgoing = JSON.parse(JSON.stringify(result.current.buildOutgoingAttachments([])));
    expect(outgoing.map((attachment: { ownerScope: string }) => attachment.ownerScope)).toEqual([
      workspaceA,
      scopeA,
    ]);
    expect(splitComposerAttachmentsForSubmit(outgoing).attachments).toHaveLength(2);
    act(() => result.current.beginSubmit(outgoing));
    act(() => result.current.completeSubmit({ result: status, outgoingAttachments: outgoing }));
    expectIndependentScopes();
    expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeA]).toBeUndefined();
    expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope[workspaceA]).toBeUndefined();
  },
);
it("preserves the second owner while suppressing and removing matching content in one composer", () => {
  seed();
  const { result } = renderHook(useBinding);
  const selected = result.current.selectedAttachments;
  expect(getAttachmentKey(selected[0] as WorkspaceComposerAttachment)).not.toBe(
    getAttachmentKey(selected[1] as WorkspaceComposerAttachment),
  );
  act(() => result.current.beginSubmit([selected[0]]));
  expect(result.current.selectedAttachments).toHaveLength(1);
  act(() =>
    result.current.removeAttachment({
      selectedAttachments: result.current.selectedAttachments,
      index: 0,
    }),
  );
  expectIndependentScopes();
  expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeA]).toBeUndefined();
  expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope[workspaceA]).toHaveLength(1);
});
it("retains existing global cleanup semantics for genuinely unowned legacy copies", () => {
  for (const scopeKey of ["legacy-a", "legacy-b"]) {
    useWorkspaceAttachmentsStore
      .getState()
      .setWorkspaceAttachments({ scopeKey, attachments: [annotation()] });
  }
  removeSentContextAttachments([annotation()]);
  expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope).toEqual({});
});
it("keeps attachments after a failed or noop submit", () => {
  seed();
  const { result } = renderHook(useBinding);
  const outgoing = result.current.buildOutgoingAttachments([]);
  for (const status of ["failed", "noop"] as const) {
    act(() => result.current.completeSubmit({ result: status, outgoingAttachments: outgoing }));
    expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeA]).toHaveLength(1);
    expectIndependentScopes();
  }
});
it("legacy global cleanup does not consume explicitly owned annotations with matching content", () => {
  const legacy = annotation();
  const owned = { ...annotation(), ownerScope: scopeB };
  useWorkspaceAttachmentsStore
    .getState()
    .setWorkspaceAttachments({ scopeKey: scopeB, attachments: [owned] });
  useWorkspaceAttachmentsStore
    .getState()
    .setWorkspaceAttachments({ scopeKey: "legacy", attachments: [legacy] });
  removeWorkspaceAttachmentsMatching(getAttachmentKey(legacy));
  expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeB]).toEqual([owned]);
  expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope.legacy).toBeUndefined();
});
it("legacy global cleanup preserves conversation-scoped previews created before owner metadata", () => {
  seed();
  const legacy = annotation();
  useWorkspaceAttachmentsStore.getState().setWorkspaceAttachments({
    scopeKey: "legacy",
    attachments: [legacy],
  });
  removeSentContextAttachments([legacy]);
  for (const scope of [scopeA, scopeB, scopeForeign]) {
    expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope[scope]).toHaveLength(1);
  }
  expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope.legacy).toBeUndefined();
});
it("a stale owned submit cannot fall back to deleting a different scope", () => {
  const owned = { ...annotation(), ownerScope: scopeA };
  useWorkspaceAttachmentsStore
    .getState()
    .setWorkspaceAttachments({ scopeKey: scopeB, attachments: [annotation()] });
  removeSentContextAttachments([owned]);
  expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeB]).toHaveLength(1);
});
