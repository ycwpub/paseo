import {
  InboxEventSchema,
  type InboxContext,
  type InboxEvent,
} from "@getpaseo/protocol/personal-inbox";
import { z } from "zod";
import {
  ConnectorCallSchema,
  ConnectorCapabilitiesSchema,
  type ConnectorCall,
  type ConnectorCapability,
} from "@getpaseo/protocol/connector-runtime";
import type { ConnectorInbox } from "./guarded-inbox.js";

export interface ConnectorPage {
  events: InboxEvent[];
  cursor: string;
  hasMore: boolean;
}
export interface ConnectorAdapter {
  id: string;
  kind: string;
  account: string;
  capabilities?: ConnectorCapability[];
  search?: ConnectorReadPort;
  archive?: ConnectorReadPort;
  history?: ConnectorReadPort;
  threads?: ConnectorReadPort;
  files?: ConnectorReadPort;
  settle?: ConnectorReadPort;
  actions?: {
    describe: (args: ConnectorCall["args"], signal?: AbortSignal) => Promise<ActionDescription>;
    execute: (
      args: ConnectorCall["args"],
      operationId: string,
      signal?: AbortSignal,
    ) => Promise<ConnectorResult>;
  };
  readPage(input: {
    cursor: string | null;
    limit: number;
    signal?: AbortSignal;
  }): Promise<ConnectorPage>;
}
export type ConnectorResult = ConnectorCall["args"][string];
export type ConnectorReadPort = (
  args: ConnectorCall["args"],
  signal?: AbortSignal,
) => Promise<ConnectorResult>;
export interface ActionDescription {
  name: string;
  visible: string;
  text: string;
}
export interface ConnectorIdentity extends InboxContext {
  connectorId: string;
}
export interface ConnectorRegistration extends InboxContext {
  adapter: ConnectorAdapter;
}
export interface ConnectorSyncResult {
  pages: number;
  ingested: number;
  replayed: number;
  hasMore: boolean;
}
export interface ConnectorServiceOptions {
  inbox: Pick<ConnectorInbox, "getCursor" | "ingestAuthorizedBatch">;
  authorize: (input: ConnectorIdentity) => boolean;
  approveAction?: (
    input: ConnectorIdentity & {
      operationId: string;
      args: ConnectorCall["args"];
      description: ActionDescription;
    },
  ) => Promise<boolean>;
}
const IdentitySchema = z.object({
  ownerId: z.string().min(1),
  scopeId: z.string().min(1),
  connectorId: z.string().min(1),
});
const PageSchema = z.object({
  events: z.array(InboxEventSchema).max(200),
  cursor: z.string().min(1).max(2048),
  hasMore: z.boolean(),
});

function key(input: ConnectorIdentity): string {
  return JSON.stringify([input.ownerId, input.scopeId, input.connectorId]);
}

/** A source cursor belongs to the Inbox transaction, never to an adapter's private memory. */
export class ConnectorService {
  private readonly adapters = new Map<string, ConnectorAdapter>();
  private readonly inFlight = new Map<string, Promise<ConnectorSyncResult>>();
  constructor(private readonly options: ConnectorServiceOptions) {}

  register(input: ConnectorRegistration): void {
    const identity = IdentitySchema.parse({ ...input, connectorId: input.adapter.id });
    if (!input.adapter.kind.trim() || !input.adapter.account.trim())
      throw new Error("Connector source identity is required");
    if (this.adapters.has(key(identity))) throw new Error("Connector already registered");
    const capabilities = ConnectorCapabilitiesSchema.parse(input.adapter.capabilities ?? ["read"]);
    if (new Set(capabilities).size !== capabilities.length)
      throw new Error("Duplicate Connector capabilities");
    for (const capability of capabilities) {
      if (capability === "read") continue;
      const port = input.adapter[capability];
      if (
        capability === "actions"
          ? !port ||
            typeof input.adapter.actions?.describe !== "function" ||
            typeof input.adapter.actions?.execute !== "function"
          : typeof port !== "function"
      )
        throw new Error(`Declared ${capability} capability has no implementation`);
    }
    if (capabilities.includes("history") && !capabilities.includes("archive"))
      throw new Error("History requires archive capability");
    this.adapters.set(key(identity), input.adapter);
  }
  unregister(input: ConnectorIdentity): void {
    const id = key(IdentitySchema.parse(input));
    this.adapters.delete(id);
    this.inFlight.delete(id);
  }

  capabilities(input: ConnectorIdentity): ConnectorCapability[] {
    const identity = IdentitySchema.parse(input),
      adapter = this.adapters.get(key(identity));
    if (!adapter) throw new Error("Connector not found");
    this.assertAuthorized(identity, adapter);
    return [...(adapter.capabilities ?? ["read"])];
  }
  async call(input: ConnectorCall & { signal?: AbortSignal }): Promise<ConnectorResult> {
    const request = ConnectorCallSchema.parse(input),
      adapter = this.adapters.get(key(request));
    if (!adapter) throw new Error("Connector not found");
    const guard = () => {
      input.signal?.throwIfAborted();
      this.assertAuthorized(request, adapter);
    };
    guard();
    if (!this.capabilities(request).includes(request.operation))
      throw new Error(`Unsupported Connector capability: ${request.operation}`);
    let result: ConnectorResult;
    if (request.operation === "actions") {
      if (!request.operationId || !this.options.approveAction)
        throw new Error("Parent action approval gate required");
      const description = z
        .object({
          name: z.string().min(1).max(256),
          visible: z.string().max(2000),
          text: z.string().max(80000),
        })
        .parse(await adapter.actions!.describe(request.args, input.signal));
      guard();
      if (
        !(await this.options.approveAction({
          ...request,
          operationId: request.operationId,
          description,
        }))
      )
        throw new Error("Action approval refused");
      guard();
      result = await adapter.actions!.execute(request.args, request.operationId, input.signal);
    } else result = await adapter[request.operation]!(request.args, input.signal);
    guard();
    return z.json().parse(result);
  }

  sync(
    input: ConnectorIdentity & { maxPages?: number; signal?: AbortSignal },
  ): Promise<ConnectorSyncResult> {
    const identity = IdentitySchema.parse(input);
    const maxPages = input.maxPages ?? 10;
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 100)
      return Promise.reject(new Error("Invalid Connector page budget"));
    const existing = this.inFlight.get(key(identity));
    if (existing) return existing;
    const task = this.pull(identity, maxPages, input.signal);
    this.inFlight.set(key(identity), task);
    void task
      .finally(() => {
        if (this.inFlight.get(key(identity)) === task) this.inFlight.delete(key(identity));
      })
      .catch(() => {});
    return task;
  }

  private assertAuthorized(input: ConnectorIdentity, adapter: ConnectorAdapter): void {
    if (!this.options.authorize(input) || this.adapters.get(key(input)) !== adapter)
      throw new Error("Source access was revoked");
  }
  private async pull(
    input: ConnectorIdentity,
    maxPages: number,
    signal?: AbortSignal,
  ): Promise<ConnectorSyncResult> {
    const adapter = this.adapters.get(key(input));
    if (!adapter) throw new Error("Connector not found");
    const source = { ...input, kind: adapter.kind, account: adapter.account };
    if (!(adapter.capabilities ?? ["read"]).includes("read"))
      throw new Error("Unsupported Connector capability: read");
    const result: ConnectorSyncResult = { pages: 0, ingested: 0, replayed: 0, hasMore: false };
    for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
      signal?.throwIfAborted();
      this.assertAuthorized(input, adapter);
      const expectedCursor = this.options.inbox.getCursor(source);
      const page = PageSchema.parse(
        await adapter.readPage({ cursor: expectedCursor, limit: 200, signal }),
      );
      signal?.throwIfAborted();
      this.assertAuthorized(input, adapter);
      if (page.hasMore && page.cursor === expectedCursor)
        throw new Error("Connector did not advance its cursor");
      const receipt = await this.options.inbox.ingestAuthorizedBatch(
        { ...source, expectedCursor, cursor: page.cursor, events: page.events },
        () => {
          signal?.throwIfAborted();
          this.assertAuthorized(input, adapter);
        },
      );
      result.pages++;
      result.ingested += receipt.ingested;
      result.replayed += receipt.replayed;
      result.hasMore = page.hasMore;
      if (!page.hasMore) break;
    }
    return result;
  }
}
