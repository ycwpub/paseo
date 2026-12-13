import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { InboxExternalOperation, InboxSource } from "@getpaseo/protocol/personal-inbox";
import type {
  OriginalsReadPort,
  OriginalMessage,
} from "../connector-runtime/originals-connector.js";
import type { InboxDeliveryAdapter, InboxDeliveryRequest } from "../personal-inbox/service.js";

/** Daemon construction inputs, never caller JSON. No credential material crosses this boundary. */
export interface ChannelOriginalsBinding {
  ownerId: string;
  scopeId: string;
  account: string;
  credentialRef: string;
  actorId: string;
  allows(permission: "daemon.read" | "daemon.manage"): boolean;
  /** Resolve an already-approved ORIGINAL request, not an Inbox-local approval. */
  resolvePermission(requestId: string): Promise<ChannelOriginalPermission | null>;
  now?: () => number;
}
export interface ChannelOriginalPermission {
  requestId: string;
  actionId: string;
  ownerId: string;
  scopeId: string;
  account: string;
  credentialRef: string;
  actorId: string;
  /** Actual transport sender; user OAuth read authority is not user send authority. */
  senderId: string;
  kind: "reply" | "forward";
  source: InboxSource;
  version: string;
  body: string;
  destination?: string;
  approved: boolean;
  expiresAt: number;
}
export interface ChannelOriginalsPort extends OriginalsReadPort {
  kind: "lark" | "wecom";
  account: string;
  actorId: string;
  senderId: string;
  assertCurrent(): void;
  /** Read-only preparation. Dispatch must call the guard immediately before the original send. */
  prepare(input: InboxDeliveryRequest): Promise<{
    dispatch(assertAuthorized: () => void): Promise<string>;
  }>;
}
type Result = Awaited<ReturnType<InboxDeliveryAdapter["send"]>>;
function sameSource(a: InboxSource, b: InboxSource) {
  return a.kind === b.kind && a.account === b.account && a.item === b.item;
}
function fingerprint(input: InboxDeliveryRequest) {
  const { item: _item, kind: _kind, ...request } = input;
  return JSON.stringify(request);
}
function targetMatches(
  binding: ChannelOriginalsBinding,
  port: Pick<ChannelOriginalsPort, "kind">,
  input: InboxDeliveryRequest,
) {
  return (
    input.ownerId === binding.ownerId &&
    input.scopeId === binding.scopeId &&
    input.item.ownerId === binding.ownerId &&
    input.item.scopeId === binding.scopeId &&
    input.key === input.item.key &&
    input.expectedVersion === input.item.version &&
    (input.expectedRevision === undefined || input.expectedRevision === input.item.revision) &&
    !input.item.provenance?.deleted &&
    input.item.source.kind === port.kind &&
    input.item.source.account === binding.account &&
    (input.kind !== "forward" || Boolean(input.destination))
  );
}
export function channelOriginalPermissionMatches(
  binding: ChannelOriginalsBinding,
  port: Pick<ChannelOriginalsPort, "kind" | "senderId">,
  input: InboxDeliveryRequest,
  permission: ChannelOriginalPermission | null,
) {
  if (
    !permission?.approved ||
    !Number.isFinite(permission.expiresAt) ||
    permission.expiresAt <= (binding.now ?? Date.now)()
  )
    return false;
  return (
    targetMatches(binding, port, input) &&
    isDeepStrictEqual(
      {
        requestId: permission.requestId,
        actionId: permission.actionId,
        ownerId: permission.ownerId,
        scopeId: permission.scopeId,
        account: permission.account,
        credentialRef: permission.credentialRef,
        actorId: permission.actorId,
        senderId: permission.senderId,
        source: permission.source,
        version: permission.version,
        kind: permission.kind,
        body: permission.body,
        destination: permission.destination,
      },
      {
        requestId: input.permissionRequestId,
        actionId: input.actionId,
        ownerId: binding.ownerId,
        scopeId: binding.scopeId,
        account: binding.account,
        credentialRef: binding.credentialRef,
        actorId: binding.actorId,
        senderId: port.senderId,
        source: input.item.source,
        version: input.expectedVersion,
        kind: input.kind,
        body: input.body,
        destination: input.destination,
      },
    )
  );
}
/** Each service enforces this independently of the caller's dispatch guard. */
export async function requireChannelOriginalPermission(
  binding: ChannelOriginalsBinding,
  port: Pick<ChannelOriginalsPort, "kind" | "senderId">,
  input: InboxDeliveryRequest,
  assertCurrent: () => void,
): Promise<() => void> {
  const assertAuthority = () => {
    assertCurrent();
    if (!binding.allows("daemon.read") || !binding.allows("daemon.manage"))
      throw new Error("Original channel live authority is required");
  };
  assertAuthority();
  const permission = await binding.resolvePermission(input.permissionRequestId);
  const assertPermission = () => {
    assertAuthority();
    if (!channelOriginalPermissionMatches(binding, port, input, permission))
      throw new Error("Exact original channel permission is required");
  };
  assertPermission();
  return assertPermission;
}
export function originalVersion(raw: unknown): string {
  return createHash("sha256").update(JSON.stringify(raw)).digest("hex");
}
/** Bounded snapshot replay. A changed snapshot replays originals, never skips changed content. */
export function originalSnapshotPage(
  originals: OriginalMessage[],
  input: Parameters<OriginalsReadPort["readOriginals"]>[0],
  identity: string,
): Awaited<ReturnType<OriginalsReadPort["readOriginals"]>> {
  input.signal?.throwIfAborted();
  if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 200)
    throw new Error("Originals page limit must be between 1 and 200");
  const digest = originalVersion([identity, originals.map((o) => [o.id, o.version])]);
  let offset = 0;
  if (input.cursor !== null) {
    const match = /^([a-f0-9]{64}):(\d+)$/.exec(input.cursor);
    if (!match || !Number.isSafeInteger(Number(match[2])))
      throw new Error("Invalid originals cursor");
    if (match[1] === digest) offset = Number(match[2]);
    if (offset > originals.length) throw new Error("Invalid originals cursor offset");
  }
  const end = Math.min(originals.length, offset + input.limit);
  return {
    originals: originals.slice(offset, end),
    cursor: `${digest}:${end}`,
    hasMore: end < originals.length,
  };
}

/** Durable no-resend claims remain owned by PersonalInboxService. This cache only retains ACK proof. */
export class ChannelOriginalsAdapter implements OriginalsReadPort, InboxDeliveryAdapter {
  readonly capabilities: ["read"] = ["read"];
  private readonly receipts = new Map<
    string,
    {
      fingerprint: string;
      kind: string;
      source: InboxSource;
      key: string;
      version: string;
      revision: number;
      result: Result;
    }
  >();
  private readonly pending = new Map<string, Promise<Result>>();
  constructor(
    private readonly options: { binding: ChannelOriginalsBinding; port: ChannelOriginalsPort },
  ) {
    const { binding, port } = options;
    if (
      !binding.ownerId ||
      !binding.scopeId ||
      !binding.credentialRef ||
      binding.account !== port.account ||
      binding.actorId !== port.actorId
    )
      throw new Error("Original channel binding identity mismatch");
  }
  private assertAuthority(manage = false) {
    if (
      !this.options.binding.allows("daemon.read") ||
      (manage && !this.options.binding.allows("daemon.manage"))
    )
      throw new Error("Original channel live authority is required");
    this.options.port.assertCurrent();
  }
  async readOriginals(input: Parameters<OriginalsReadPort["readOriginals"]>[0]) {
    this.assertAuthority();
    input.signal?.throwIfAborted();
    const result = await this.options.port.readOriginals(input);
    this.assertAuthority();
    input.signal?.throwIfAborted();
    return result;
  }
  private matches(input: InboxDeliveryRequest, permission: ChannelOriginalPermission | null) {
    const { binding, port } = this.options;
    return channelOriginalPermissionMatches(binding, port, input, permission);
  }
  private async approved(input: InboxDeliveryRequest) {
    this.assertAuthority(true);
    if (!targetMatches(this.options.binding, this.options.port, input))
      throw new Error("Original delivery owner or source mismatch");
    const permission = await this.options.binding.resolvePermission(input.permissionRequestId);
    this.assertAuthority(true);
    if (!this.matches(input, permission))
      throw new Error("Exact original channel permission is required");
    return permission;
  }
  async authorize(input: InboxDeliveryRequest): Promise<boolean> {
    try {
      await this.approved(input);
      return true;
    } catch {
      return false;
    }
  }
  send(input: InboxDeliveryRequest): Promise<Result> {
    this.assertAuthority(true);
    if (!targetMatches(this.options.binding, this.options.port, input))
      return Promise.resolve({
        status: "failed",
        error: "Original delivery owner or source mismatch",
      });
    const key = input.actionId;
    const prior = this.receipts.get(key);
    if (
      prior &&
      (prior.fingerprint !== fingerprint(input) ||
        prior.kind !== input.kind ||
        !sameSource(prior.source, input.item.source))
    )
      return Promise.reject(new Error("Original delivery action conflict"));
    const active = this.pending.get(key);
    if (active) return active;
    if (prior && prior.result.status !== "failed") return Promise.resolve(prior.result);
    for (const [id, receipt] of this.receipts) {
      if (
        id !== key &&
        receipt.result.status === "unknown" &&
        sameSource(receipt.source, input.item.source)
      )
        return Promise.resolve({
          status: "unknown",
          error: "Original delivery requires reconciliation",
        });
    }
    if (!prior && this.receipts.size >= 5000)
      return Promise.resolve({
        status: "failed",
        error: "Original delivery receipt limit reached",
      });
    this.receipts.set(key, {
      fingerprint: fingerprint(input),
      kind: input.kind,
      source: { ...input.item.source },
      key: input.key,
      version: input.expectedVersion,
      revision: input.item.revision,
      result: { status: "unknown", error: "Original delivery pending" },
    });
    const work = this.dispatch(input)
      .then((result) => {
        this.receipts.get(key)!.result = result;
        return result;
      })
      .finally(() => this.pending.delete(key));
    this.pending.set(key, work);
    return work;
  }
  private async dispatch(input: InboxDeliveryRequest): Promise<Result> {
    let attempted = false;
    try {
      await this.approved(input);
      const prepared = await this.options.port.prepare(input);
      const permission = await this.approved(input);
      const externalId = await prepared.dispatch(() => {
        this.assertAuthority(true);
        if (!this.matches(input, permission))
          throw new Error("Original permission expired before dispatch");
        attempted = true;
      });
      if (!externalId) throw new Error("Original provider receipt is missing");
      return { status: "succeeded", externalId };
    } catch {
      return attempted
        ? { status: "unknown", error: "Original delivery outcome is unknown; do not resend" }
        : { status: "failed", error: "Original delivery authority or source is unavailable" };
    }
  }
  async reconcile(input: {
    operation: InboxExternalOperation;
    source: InboxSource;
  }): Promise<{ status: "succeeded"; externalId: string } | null> {
    this.assertAuthority();
    const { binding } = this.options;
    if (input.operation.ownerId !== binding.ownerId || input.operation.scopeId !== binding.scopeId)
      throw new Error("Original receipt owner authority mismatch");
    const receipt = this.receipts.get(input.operation.actionId);
    if (
      !receipt ||
      receipt.fingerprint !== input.operation.fingerprint ||
      receipt.kind !== input.operation.kind ||
      receipt.key !== input.operation.key ||
      receipt.version !== input.operation.version ||
      receipt.revision !== input.operation.revision ||
      !sameSource(receipt.source, input.source) ||
      receipt.result.status !== "succeeded"
    )
      return null;
    return receipt.result;
  }
}
