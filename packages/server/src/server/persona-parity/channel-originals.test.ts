import { expect, it, vi } from "vitest";
import type { InboxDeliveryRequest } from "../personal-inbox/service.js";
import {
  ChannelOriginalsAdapter,
  originalSnapshotPage,
  type ChannelOriginalPermission,
  type ChannelOriginalsBinding,
  type ChannelOriginalsPort,
} from "./channel-originals.js";

function fixture() {
  let live = true;
  let now = 100;
  const request = {
    ownerId: "owner",
    scopeId: "personal:owner",
    key: "key",
    expectedVersion: "v1",
    expectedRevision: 1,
    actionId: "action",
    permissionRequestId: "original-permission",
    body: "answer",
    kind: "reply",
    item: {
      ownerId: "owner",
      scopeId: "personal:owner",
      key: "key",
      version: "v1",
      revision: 1,
      source: { kind: "lark", account: "app", item: "message" },
      provenance: {},
    },
  } as InboxDeliveryRequest;
  let permission: ChannelOriginalPermission | null = {
    requestId: request.permissionRequestId,
    actionId: request.actionId,
    ownerId: "owner",
    scopeId: "personal:owner",
    account: "app",
    credentialRef: "configured-lark",
    actorId: "ou_owner",
    kind: "reply",
    senderId: "lark-bot:app",
    source: request.item.source,
    version: "v1",
    body: "answer",
    expiresAt: 200,
    approved: true,
  };
  const binding: ChannelOriginalsBinding = {
    ownerId: "owner",
    scopeId: "personal:owner",
    account: "app",
    credentialRef: "configured-lark",
    actorId: "ou_owner",
    allows: () => live,
    resolvePermission: vi.fn(async () => permission),
    now: () => now,
  };
  const dispatch = vi.fn(async () => "provider-id");
  const port: ChannelOriginalsPort = {
    kind: "lark",
    account: "app",
    actorId: "ou_owner",
    senderId: "lark-bot:app",
    assertCurrent() {},
    readOriginals: vi.fn(async () => ({ originals: [], cursor: "cursor", hasMore: false })),
    prepare: vi.fn(async () => ({
      dispatch: (guard) => {
        guard();
        return dispatch();
      },
    })),
  };
  const adapter = new ChannelOriginalsAdapter({ binding, port });
  return {
    adapter,
    binding,
    port,
    dispatch,
    request,
    revoke: () => {
      live = false;
    },
    expire: () => {
      now = 200;
    },
    permission: (value: Partial<ChannelOriginalPermission> | null) => {
      permission = value && { ...permission!, ...value };
    },
  };
}

it("rejects wrong owners and exact original permission mismatches without dispatch", async () => {
  const f = fixture();
  expect(await f.adapter.authorize({ ...f.request, ownerId: "other" })).toBe(false);
  expect((await f.adapter.send({ ...f.request, ownerId: "other" })).status).toBe("failed");
  expect((await f.adapter.send(f.request)).status).toBe("succeeded");
  for (const mismatch of [
    { requestId: "inbox-approval" },
    { actionId: "other-action" },
    { actorId: "other" },
    { senderId: "user:ou_owner" },
    { credentialRef: "other" },
    { body: "different" },
    { version: "stale" },
    { kind: "forward" as const },
    { destination: "elsewhere" },
    { approved: false },
    { expiresAt: 100 },
    { source: { ...f.request.item.source, item: "other" } },
  ]) {
    const fresh = fixture();
    fresh.permission(mismatch);
    expect(await fresh.adapter.authorize(fresh.request)).toBe(false);
    expect((await fresh.adapter.send(fresh.request)).status).toBe("failed");
    expect(fresh.dispatch).not.toHaveBeenCalled();
  }
});

it("revalidates permission and live scopes after asynchronous original preparation", async () => {
  const f = fixture();
  expect(await f.adapter.authorize(f.request)).toBe(true);
  vi.mocked(f.port.prepare).mockImplementation(async () => {
    f.revoke();
    return {
      dispatch: async (guard) => {
        guard();
        return f.dispatch();
      },
    };
  });
  expect((await f.adapter.send(f.request)).status).toBe("failed");
  expect(f.dispatch).not.toHaveBeenCalled();
  const stale = fixture();
  vi.mocked(stale.port.prepare).mockImplementation(async () => {
    stale.permission(null);
    return {
      dispatch: async (guard) => {
        guard();
        return stale.dispatch();
      },
    };
  });
  expect((await stale.adapter.send(stale.request)).status).toBe("failed");
  expect(stale.dispatch).not.toHaveBeenCalled();
});

it("never resends uncertain or concurrent operations and never reconciles absence as success", async () => {
  const f = fixture();
  f.dispatch.mockRejectedValue(new Error("ack lost"));
  const [one, two] = await Promise.all([f.adapter.send(f.request), f.adapter.send(f.request)]);
  expect(one.status).toBe("unknown");
  expect(two).toEqual(one);
  expect(await f.adapter.send(f.request)).toEqual(one);
  expect(f.dispatch).toHaveBeenCalledTimes(1);
  expect(
    await f.adapter.reconcile({
      source: f.request.item.source,
      operation: {
        ...f.request,
        kind: "reply",
        version: "v1",
        revision: 1,
        status: "unknown",
        at: 100,
        fingerprint: JSON.stringify({ ...f.request, item: undefined, kind: undefined }),
      },
    }),
  ).toBeNull();
});

it("retains only positive provider receipts and rejects action reuse or revoked receipt reads", async () => {
  const f = fixture();
  const result = await f.adapter.send(f.request);
  expect(result).toEqual({ status: "succeeded", externalId: "provider-id" });
  expect(await f.adapter.send(f.request)).toEqual(result);
  await expect(f.adapter.send({ ...f.request, body: "changed" })).rejects.toThrow("conflict");
  const { item: _item, kind: _kind, ...input } = f.request;
  const operation = {
    ...input,
    kind: "reply" as const,
    version: "v1",
    revision: 1,
    status: "claimed" as const,
    at: 100,
    fingerprint: JSON.stringify(input),
  };
  expect(await f.adapter.reconcile({ operation, source: f.request.item.source })).toEqual({
    status: "succeeded",
    externalId: "provider-id",
  });
  expect(
    await f.adapter.reconcile({
      operation: { ...operation, fingerprint: "other" },
      source: f.request.item.source,
    }),
  ).toBeNull();
  f.revoke();
  await expect(f.adapter.reconcile({ operation, source: f.request.item.source })).rejects.toThrow(
    "authority",
  );
});

it("replays changed original snapshots and rejects malformed cursors and page budgets", () => {
  const original = {
    id: "one",
    version: "v1",
    changedAt: 1,
    body: "original",
    sourceUrl: "lark://one",
    raw: { text: "original" },
  };
  const originals = [original, { ...original, id: "two" }];
  const first = originalSnapshotPage(originals, { cursor: null, limit: 1 }, "account/chat");
  expect(first.hasMore).toBe(true);
  const last = originalSnapshotPage(originals, { cursor: first.cursor, limit: 1 }, "account/chat");
  expect(last.originals[0]?.id).toBe("two");
  expect(
    originalSnapshotPage(originals, { cursor: last.cursor, limit: 1 }, "account/chat").originals,
  ).toEqual([]);
  expect(
    originalSnapshotPage(
      [{ ...original, version: "v2" }, originals[1]!],
      { cursor: last.cursor, limit: 1 },
      "account/chat",
    ).originals[0]?.version,
  ).toBe("v2");
  expect(() =>
    originalSnapshotPage(originals, { cursor: "invalid", limit: 1 }, "account/chat"),
  ).toThrow("cursor");
  expect(() =>
    originalSnapshotPage(originals, { cursor: null, limit: 201 }, "account/chat"),
  ).toThrow("limit");
  const abort = new AbortController();
  abort.abort();
  expect(() =>
    originalSnapshotPage(
      originals,
      { cursor: null, limit: 1, signal: abort.signal },
      "account/chat",
    ),
  ).toThrow();
});
