// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { DocumentAttachmentPreview, documentAttachmentPath } from "./document-attachment-preview";
import type { ComposerAttachment } from "./types";

const mock = vi.hoisted(() => ({ directory: "/workspace" as string | null }));
vi.mock("@/panels/pane-context", () => ({
  usePaneContext: () => ({ serverId: "attachment-host", workspaceId: "attachment-workspace" }),
}));
vi.mock("@/stores/session-store-hooks", () => ({ useWorkspaceDirectory: () => mock.directory }));
vi.mock("@/file-pane/document-preview", () => ({
  DocumentPreview: (props: { serverId: string; workspaceRoot: string; path: string }) => (
    <output data-testid="authorized-document">{JSON.stringify(props)}</output>
  ),
}));
const workspaceFile: ComposerAttachment = {
  kind: "workspace_file",
  path: "/workspace/report.docx",
  selection: { kind: "whole_file" },
};
const image = { ...workspaceFile, path: "/workspace/photo.png" };
beforeEach(() => {
  mock.directory = "/workspace";
});
afterEach(cleanup);

it("resolves sent, local and workspace attachments without treating images as documents", () => {
  expect(
    documentAttachmentPath({
      type: "uploaded_file",
      id: "sent",
      fileName: "sent.pdf",
      size: 100,
      path: "/workspace/sent.pdf",
      mimeType: "application/pdf",
    }),
  ).toBe("/workspace/sent.pdf");
  expect(documentAttachmentPath(workspaceFile)).toBe(workspaceFile.path);
  expect(
    documentAttachmentPath({
      kind: "file",
      attachment: {
        type: "uploaded_file",
        id: "local",
        fileName: "local.xlsx",
        size: 100,
        path: "/workspace/local.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
    }),
  ).toBe("/workspace/local.xlsx");
  const result = render(<DocumentAttachmentPreview attachment={image} />);
  expect(result.queryByText("预览文档")).toBeNull();
});

it("opens the real attachment modal with the owning Host/path and unmounts the preview on close", () => {
  const result = render(<DocumentAttachmentPreview attachment={workspaceFile} />);
  expect(result.queryByTestId("authorized-document")).toBeNull();
  fireEvent.click(result.getByText("预览文档"));
  expect(JSON.parse(result.getByTestId("authorized-document").textContent!)).toMatchObject({
    serverId: "attachment-host",
    workspaceRoot: "/workspace",
    path: workspaceFile.path,
    active: true,
  });
  fireEvent.click(result.getByText("关闭预览"));
  expect(result.queryByTestId("authorized-document")).toBeNull();
});

it("does not authorize an attachment when its workspace is unavailable", () => {
  mock.directory = null;
  const result = render(<DocumentAttachmentPreview attachment={workspaceFile} />);
  fireEvent.click(result.getByText("预览文档"));
  expect(result.getByText("Workspace 不可用，无法授权预览文件")).toBeTruthy();
  expect(result.queryByTestId("authorized-document")).toBeNull();
});

it("is wired into both the composer and sent message attachment surfaces", () => {
  const composer = readFileSync("src/composer/index.tsx", "utf8");
  const message = readFileSync("src/components/message.tsx", "utf8");
  expect(composer).toContain("<DocumentAttachmentPreview attachment={attachment}");
  expect(message).toContain("<DocumentAttachmentPreview attachment={attachment}");
});
