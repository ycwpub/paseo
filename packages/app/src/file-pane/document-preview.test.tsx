// @vitest-environment jsdom
import React from "react";
import { Blob as NodeBlob } from "node:buffer";
import { render, cleanup, waitFor, act } from "@testing-library/react";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { DocumentPreview } from "./document-preview";
import { normalizeStoredHostProfile } from "@/types/host-connection";

const mocked = vi.hoisted(() => {
  const token = vi.fn();
  return { token, client: { requestDownloadToken: token }, hosts: [] as unknown[] };
});
vi.mock("@/runtime/host-runtime", () => ({ useHosts: () => mocked.hosts }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (state: unknown) => unknown) =>
    select({ sessions: { host: { client: mocked.client } } }),
}));
const props = {
  serverId: "host",
  workspaceRoot: "/workspace",
  path: "/workspace/report.pdf",
  active: true,
};
const create = vi.fn(() => "blob:local-pdf");
const revoke = vi.fn();
beforeEach(() => {
  create.mockClear();
  revoke.mockClear();
  mocked.token.mockReset().mockResolvedValue({ token: "authorized" });
  mocked.hosts = [
    normalizeStoredHostProfile({
      serverId: "host",
      connections: [{ type: "directTcp", endpoint: "localhost:6767" }],
    }),
  ];
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response("%PDF-1.4\nfixture", { headers: { "Content-Type": "application/pdf" } }),
    ),
  );
  Object.defineProperty(URL, "createObjectURL", { value: create, configurable: true });
  Object.defineProperty(URL, "revokeObjectURL", { value: revoke, configurable: true });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("mounts a local PDF viewer after authorization and revokes the Blob URL on close", async () => {
  const result = render(<DocumentPreview {...props} />);
  const frame = await result.findByTestId("document-pdf-viewer");
  expect(frame.getAttribute("src")).toBe("blob:local-pdf");
  expect(mocked.token).toHaveBeenCalledWith("/workspace", "/workspace/report.pdf");
  result.unmount();
  expect(revoke).toHaveBeenCalledWith("blob:local-pdf");
});

it("aborts and rejects a late authorization after switching to another file", async () => {
  let finish: ((value: { token: string }) => void) | undefined;
  mocked.token.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const result = render(<DocumentPreview {...props} />);
  result.rerender(<DocumentPreview {...props} path="/workspace/other.pdf" />);
  await result.findByTestId("document-pdf-viewer");
  await act(async () => {
    finish?.({ token: "stale" });
  });
  expect(create).toHaveBeenCalledOnce();
  expect(vi.mocked(fetch)).toHaveBeenCalledOnce();
});

it("revokes an existing viewer and does not fetch while its panel is hidden", async () => {
  const result = render(<DocumentPreview {...props} />);
  await result.findByTestId("document-pdf-viewer");
  result.rerender(<DocumentPreview {...props} active={false} />);
  expect(result.queryByTestId("document-pdf-viewer")).toBeNull();
  expect(revoke).toHaveBeenCalledOnce();
  expect(vi.mocked(fetch)).toHaveBeenCalledOnce();
});

it("shows explicit unavailable state for Relay-only Hosts without authorizing or uploading", async () => {
  mocked.hosts = [
    normalizeStoredHostProfile({
      serverId: "host",
      connections: [{ type: "relay", relayEndpoint: "relay:443", daemonPublicKeyB64: "public" }],
    }),
  ];
  const result = render(<DocumentPreview {...props} />);
  await waitFor(() => expect(result.getByRole("alert").textContent).toContain("直连 HTTP"));
  expect(mocked.token).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
