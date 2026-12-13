import {
  JournalStore,
  NativeFailure,
  NativeParentSession,
  SessionAction,
  SessionAck,
  SessionKey,
  SessionProjection,
} from "./NativeSession";

export interface HostProfile {
  id: string;
  ownerID: string;
  serverID: string;
  endpoint: string;
  clientID: string;
  name: string;
}
export interface HostCredential {
  kind: "localCredential" | "password";
  token?: string;
  password?: string;
}
export interface WireSocket {
  open(endpoint: string, frame: (text: string) => void, closed: () => void): Promise<void>;
  send(text: string): Promise<void>;
  close(): void;
}
type ObjectValue = Record<string, unknown>;
interface Checkpoint {
  profile: string;
  permissions: string[];
  operations: Record<string, Record<string, string[]>>;
  projections: SessionProjection[];
}
interface Reply {
  type: string;
  module?: string;
  operation?: string;
  resolve: (payload: ObjectValue) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}
function object(value: unknown): ObjectValue {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new NativeFailure("invalid_request", "Invalid Paseo object");
  return value as ObjectValue;
}
export function validateHost(profile: HostProfile): void {
  if (
    !profile ||
    ![profile.id, profile.ownerID, profile.serverID, profile.clientID, profile.name].every(
      (v) => typeof v === "string" && v.length > 0 && v.length <= 200,
    ) ||
    profile.name.length > 120 ||
    !profile.name.trim() ||
    typeof profile.endpoint !== "string" ||
    profile.endpoint.length > 2048 ||
    !/^(wss:\/\/[a-zA-Z0-9.[\]:-]+|ws:\/\/(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?)(\/[^?#@]*)?$/.test(
      profile.endpoint,
    )
  )
    throw new NativeFailure(
      "invalid_request",
      "Use a credential-free enrolled wss host (ws only on loopback)",
    );
}
export function profileKey(profile: HostProfile): string {
  validateHost(profile);
  return encodeURIComponent(
    JSON.stringify([
      profile.id,
      profile.ownerID,
      profile.serverID,
      profile.endpoint,
      profile.clientID,
    ]),
  );
}
/** Single original hello/session envelope; no hub, alternate message protocol or offline success. */
export class EnrolledTransport implements NativeParentSession {
  connected = false;
  get ownerID(): string {
    return this.profile.ownerID;
  }
  get enrolledServerID(): string {
    return this.profile.serverID;
  }
  private admitted = false;
  private epoch = 0;
  private socket?: WireSocket;
  private pending: Map<string, Reply> = new Map();
  private retired: Set<string> = new Set();
  private eventSubscription?: string;
  approvals: ObjectValue[] = [];
  private opening?: Promise<void>;
  private writes: Promise<void> = Promise.resolve();
  private constructor(
    readonly profile: HostProfile,
    private credential: HostCredential,
    private store: JournalStore,
    private socketFactory: () => WireSocket,
    private requestID: () => string,
    private state: Checkpoint,
    private timeout: number,
  ) {}
  static async open(
    profile: HostProfile,
    credential: HostCredential,
    store: JournalStore,
    factory: () => WireSocket,
    requestID: () => string,
    timeout: number = 20000,
  ): Promise<EnrolledTransport> {
    validateHost(profile);
    let secret: string | undefined;
    if (credential.kind === "localCredential") secret = credential.token;
    else if (credential.kind === "password") secret = credential.password;
    if (
      !secret ||
      secret.length > 16384 ||
      !Number.isFinite(timeout) ||
      timeout <= 0 ||
      timeout > 60000
    )
      throw new NativeFailure("permission_denied", "Enrolled credentials unavailable");
    const raw = await store.read();
    const state: Checkpoint = raw
      ? (JSON.parse(raw) as Checkpoint)
      : { profile: profileKey(profile), permissions: [], operations: {}, projections: [] };
    if (
      state.profile !== profileKey(profile) ||
      !Array.isArray(state.permissions) ||
      state.permissions.some((p) => typeof p !== "string") ||
      !state.operations ||
      !Array.isArray(state.projections) ||
      state.projections.length > 50 ||
      state.projections.some(
        (p) =>
          p.key.ownerID !== profile.ownerID ||
          p.key.serverID !== profile.serverID ||
          !p.key.sessionID ||
          !Number.isSafeInteger(p.revision) ||
          p.revision < 1,
      )
    )
      throw new NativeFailure("permission_denied", "Persisted profile mismatch");
    return new EnrolledTransport(profile, credential, store, factory, requestID, state, timeout);
  }
  async connect(): Promise<void> {
    if (this.connected) return;
    if (this.opening) return this.opening;
    const work = this.admit();
    this.opening = work;
    try {
      await work;
    } finally {
      if (this.opening === work) this.opening = undefined;
    }
  }
  private async admit(): Promise<void> {
    this.disconnect();
    const epoch = this.epoch;
    const socket = this.socketFactory();
    this.socket = socket;
    try {
      await socket.open(
        this.profile.endpoint,
        (text) => {
          if (this.epoch !== epoch) return;
          try {
            this.receive(text);
          } catch (error) {
            this.disconnect(error as Error);
          }
        },
        () => {
          if (this.epoch === epoch) this.disconnect();
        },
      );
      if (this.epoch !== epoch)
        throw new NativeFailure("unavailable", "Host changed while opening socket");
      const info = await this.exchange(
        "__hello",
        "status",
        {
          type: "hello",
          clientId: this.profile.clientID,
          clientName: this.profile.name,
          clientType: "mobile",
          protocolVersion: 1,
          auth: this.credential,
          capabilities: {
            hello_rejection: true,
            evolvable_hello_rejection: true,
            owned_subscriptions: true,
            explicit_event_subscriptions: true,
          },
        },
        false,
      );
      if (object(info.features ?? {}).personaParity === true) {
        const result = object(
          await this.persona("query", "personal-tasks", "capabilities", {}, true),
        );
        const operations = object(result.operations);
        const lists = Object.values(operations).flatMap((lane) => Object.values(object(lane)));
        if (
          lists.some((names) => !Array.isArray(names) || names.some((n) => typeof n !== "string"))
        )
          throw new NativeFailure("invalid_request", "Invalid capabilities");
        this.state.operations = operations as Record<string, Record<string, string[]>>;
      } else this.state.operations = {};
      await this.exchange(this.requestID(), "session.events.set_subscription.response", {
        type: "session.events.set_subscription.request",
        events: ["status.server_info", "agent_permission_request", "agent_permission_resolved"],
      });
      if (this.epoch !== epoch || !this.admitted || !this.eventSubscription)
        throw new NativeFailure("unavailable", "Admission changed");
      await this.persist();
      if (this.epoch !== epoch || !this.admitted)
        throw new NativeFailure("unavailable", "Admission changed during persistence");
      this.connected = true;
    } catch (error) {
      if (epoch === this.epoch) this.disconnect(error as Error);
      await this.writes;
      throw error;
    }
  }
  disconnect(error: Error = new NativeFailure("unavailable", "Paseo session disconnected")): void {
    this.epoch++;
    this.connected = false;
    this.admitted = false;
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
    this.eventSubscription = undefined;
    this.approvals = [];
    for (const reply of this.pending.values()) {
      clearTimeout(reply.timer);
      reply.reject(error);
    }
    this.pending.clear();
    this.retired.clear();
  }
  authorized(operation: string): boolean {
    const permissions = this.state.permissions;
    if (
      ["session.read", "surface.open", "surface.snapshot", "surface.liveview"].includes(operation)
    )
      return permissions.includes("workspace.read");
    if (!permissions.includes("workspace.write")) return false;
    if (["session.message", "session.seen", "session.approval"].includes(operation)) return true;
    return (
      operation === "session.todo" &&
      permissions.includes("daemon.manage") &&
      this.supports("personal-tasks", "mutate", "createTodo")
    );
  }
  private supports(module: string, lane: string, operation: string): boolean {
    return this.state.operations[module]?.[lane]?.includes(operation) === true;
  }
  private require(key: SessionKey, operation: string): void {
    if (
      !key ||
      key.ownerID !== this.ownerID ||
      key.serverID !== this.profile.serverID ||
      !key.sessionID ||
      !this.authorized(operation)
    )
      throw new NativeFailure("permission_denied", "Enrolled host/session mismatch");
  }
  async persona(
    lane: string,
    module: string,
    operation: string,
    input: ObjectValue,
    bootstrap = false,
    id = this.requestID(),
  ): Promise<unknown> {
    if (
      !["query", "mutate"].includes(lane) ||
      !this.admitted ||
      (!bootstrap && (!this.connected || !this.supports(module, lane, operation))) ||
      !this.state.permissions.includes(lane === "query" ? "daemon.read" : "daemon.manage")
    )
      throw new NativeFailure("unsupported", "Persona operation unavailable");
    const payload = await this.exchange(
      id,
      `persona.${lane}.response`,
      { type: `persona.${lane}.request`, payload: { module, operation, input } },
      true,
      module,
      operation,
    );
    await this.writes;
    if (
      !this.admitted ||
      !this.state.permissions.includes(lane === "query" ? "daemon.read" : "daemon.manage")
    )
      throw new NativeFailure("permission_denied", "Authorization revoked during request");
    if (payload.error) {
      const error = object(payload.error);
      throw new NativeFailure(String(error.code), String(error.message));
    }
    if (!("result" in payload))
      throw new NativeFailure("invalid_request", "Missing Persona result");
    return payload.result;
  }
  async sessions(): Promise<SessionProjection[]> {
    if (!this.authorized("session.read"))
      throw new NativeFailure("permission_denied", "Session directory denied");
    if (!this.connected)
      return JSON.parse(JSON.stringify(this.state.projections)) as SessionProjection[];
    const payload = await this.exchange(this.requestID(), "fetch_agents_response", {
      type: "fetch_agents_request",
      page: { limit: 50 },
    });
    if (!Array.isArray(payload.entries))
      throw new NativeFailure("invalid_request", "Invalid Agent directory");
    const rows = payload.entries.map((e) => this.project(object(object(e).agent), []));
    if (!this.authorized("session.read"))
      throw new NativeFailure("permission_denied", "Directory authorization revoked");
    this.state.projections = rows;
    await this.persist();
    return rows;
  }
  async projection(key: SessionKey): Promise<SessionProjection> {
    this.require(key, "session.read");
    if (!this.connected) {
      const cached = this.state.projections.find((p) => p.key.sessionID === key.sessionID);
      if (!cached) throw new NativeFailure("unavailable", "No cached Agent on this host");
      return JSON.parse(JSON.stringify(cached)) as SessionProjection;
    }
    const payload = await this.exchange(this.requestID(), "fetch_agent_timeline_response", {
      type: "fetch_agent_timeline_request",
      agentId: key.sessionID,
      direction: "tail",
      projection: "canonical",
      limit: 200,
      wholeTurns: true,
    });
    if (payload.agentId !== key.sessionID || payload.error || !Array.isArray(payload.entries))
      throw new NativeFailure("conflict", "Timeline correlation mismatch");
    const row = this.project(object(payload.agent), payload.entries);
    this.require(key, "session.read");
    if (row.key.sessionID !== key.sessionID)
      throw new NativeFailure("conflict", "Agent identity mismatch");
    this.state.projections = this.state.projections
      .filter((p) => p.key.sessionID !== key.sessionID)
      .slice(-49)
      .concat(row);
    await this.persist();
    return row;
  }
  private project(agent: ObjectValue, entries: unknown[]): SessionProjection {
    const updatedAt = Date.parse(String(agent.updatedAt));
    if (
      typeof agent.id !== "string" ||
      !agent.id ||
      !Number.isSafeInteger(updatedAt) ||
      updatedAt < 1
    )
      throw new NativeFailure("invalid_request", "Invalid original Agent");
    const messages = entries.flatMap((e) => {
      const row = object(e);
      const item = object(row.item);
      if (
        !["user_message", "assistant_message"].includes(String(item.type)) ||
        typeof item.text !== "string"
      )
        return [];
      return [
        {
          id: String(item.messageId ?? item.clientMessageId ?? row.seqStart),
          role: item.type === "user_message" ? "user" : "assistant",
          text: item.text,
        },
      ];
    });
    return {
      key: { ownerID: this.ownerID, serverID: this.profile.serverID, sessionID: agent.id },
      revision: updatedAt,
      title: typeof agent.title === "string" ? agent.title : agent.id,
      messages,
      summary: typeof agent.status === "string" ? agent.status : "",
      updatedAt,
    };
  }
  async perform(action: SessionAction): Promise<SessionAck> {
    this.require(action.key, "session." + action.kind);
    if (!this.connected || action.expiresAt <= Date.now())
      throw new NativeFailure("unavailable", "Offline or expired dispatch");
    if (action.kind === "message") {
      const p = await this.exchange(action.id, "send_agent_message_response", {
        type: "send_agent_message_request",
        agentId: action.key.sessionID,
        messageId: action.id,
        text: action.text,
      });
      if (
        p.agentId !== action.key.sessionID ||
        p.accepted !== true ||
        (p.messageId !== undefined && p.messageId !== action.id)
      )
        throw new NativeFailure("conflict", "Agent message receipt mismatch");
    } else if (action.kind === "seen") {
      const p = await this.exchange(action.id, "clear_agent_attention_response", {
        type: "clear_agent_attention",
        agentId: action.key.sessionID,
      });
      if (
        p.error ||
        !Array.isArray(p.agents) ||
        !p.agents.some((a) => object(a).id === action.key.sessionID)
      )
        throw new NativeFailure("conflict", "Attention receipt mismatch");
    } else if (action.kind === "todo") {
      if (action.text.length > 2000)
        throw new NativeFailure("invalid_request", "Todo title too long");
      const todo = object(
        await this.persona(
          "mutate",
          "personal-tasks",
          "createTodo",
          { title: action.text, assistantId: action.key.sessionID },
          false,
          action.id,
        ),
      );
      if (typeof todo.id !== "string" || todo.title !== action.text)
        throw new NativeFailure("conflict", "Todo receipt mismatch");
    } else throw new NativeFailure("unsupported", "Unsupported action");
    this.require(action.key, "session." + action.kind);
    return { action, revision: action.revision };
  }
  async approve(key: SessionKey, id: string, allow: boolean): Promise<void> {
    this.require(key, "session.approval");
    if (
      !this.connected ||
      !this.approvals.some((p) => p.agentId === key.sessionID && object(p.request).id === id)
    )
      throw new NativeFailure("conflict", "Approval no longer pending");
    await this.socket!.send(
      JSON.stringify({
        type: "session",
        message: {
          type: "agent_permission_response",
          agentId: key.sessionID,
          requestId: id,
          response: { behavior: allow ? "allow" : "deny" },
        },
      }),
    );
  }
  private persist(): Promise<void> {
    const raw = JSON.stringify(this.state);
    const work = this.writes.then(() => this.store.write(raw));
    this.writes = work.catch(() => undefined);
    return work;
  }
  private exchange(
    id: string,
    type: string,
    message: ObjectValue,
    wrapped = true,
    module?: string,
    operation?: string,
  ): Promise<ObjectValue> {
    if (
      !id ||
      id.length > 256 ||
      !this.socket ||
      this.pending.has(id) ||
      this.retired.has(id) ||
      this.retired.size >= 10000 ||
      this.pending.size >= 64
    )
      return Promise.reject(
        new NativeFailure("conflict", "Request identity or capacity unavailable"),
      );
    const epoch = this.epoch;
    const wire = Object.assign({}, message);
    if (wrapped) {
      if (wire.payload) wire.payload = Object.assign({}, object(wire.payload), { requestId: id });
      else wire.requestId = id;
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (epoch === this.epoch)
          this.finish(id, undefined, new NativeFailure("timeout", "Dispatch outcome unknown"));
      }, this.timeout);
      this.pending.set(id, { type, module, operation, resolve, reject, timer });
      this.socket!.send(JSON.stringify(wrapped ? { type: "session", message: wire } : wire)).catch(
        (error) => {
          if (epoch === this.epoch) this.finish(id, undefined, error as Error);
        },
      );
    });
  }
  private finish(id: string, payload?: ObjectValue, error?: Error): void {
    const reply = this.pending.get(id);
    if (!reply) return;
    this.pending.delete(id);
    this.retired.add(id);
    clearTimeout(reply.timer);
    if (error) reply.reject(error);
    else reply.resolve(payload!);
  }
  private receive(text: string): void {
    if (text.length > 4 * 1024 * 1024) throw new NativeFailure("invalid_request", "Oversize frame");
    const envelope = object(JSON.parse(text));
    if (["hello.rejected", "connection.approval_required"].includes(String(envelope.type))) {
      this.state.permissions = [];
      this.state.operations = {};
      this.persist().catch((error) => this.disconnect(error as Error));
      throw new NativeFailure("permission_denied", "Host enrollment rejected or requires approval");
    }
    if (envelope.type !== "session") return;
    const message = object(envelope.message);
    const payload = object(message.payload);
    if (message.type === "status" && payload.status === "server_info") {
      this.receiveServerInfo(payload);
      return;
    }
    if (!this.admitted)
      throw new NativeFailure("permission_denied", "Session data before admission");
    this.receiveSession(message, payload);
  }
  private receiveServerInfo(payload: ObjectValue): void {
    if (
      payload.serverId !== this.profile.serverID ||
      (payload.protocolVersion !== undefined && payload.protocolVersion !== 1) ||
      !Array.isArray(payload.permissions) ||
      payload.permissions.some((p) => typeof p !== "string")
    ) {
      this.state.permissions = [];
      this.state.operations = {};
      this.persist().catch((error) => this.disconnect(error as Error));
      throw new NativeFailure("permission_denied", "Pinned host or explicit permissions mismatch");
    }
    this.admitted = true;
    this.state.permissions = payload.permissions as string[];
    if (object(payload.features ?? {}).personaParity !== true) this.state.operations = {};
    this.persist().catch((error) => this.disconnect(error as Error));
    this.finish("__hello", payload);
  }
  private receiveSession(message: ObjectValue, payload: ObjectValue): void {
    const id = String(payload.requestId ?? "");
    const reply = this.pending.get(id);
    if (
      message.type === "session.events.set_subscription.response" &&
      reply?.type === message.type &&
      typeof payload.subscriptionId === "string"
    )
      this.eventSubscription = payload.subscriptionId;
    if (
      message.type === "agent_permission_request" &&
      this.eventSubscription &&
      payload.subscriptionId === this.eventSubscription
    ) {
      const request = object(payload.request);
      if (typeof request.id !== "string" || typeof payload.agentId !== "string") return;
      this.approvals = this.approvals
        .filter((p) => p.agentId !== payload.agentId || object(p.request).id !== request.id)
        .slice(-99)
        .concat(payload);
      return;
    }
    if (
      message.type === "agent_permission_resolved" &&
      this.eventSubscription &&
      payload.subscriptionId === this.eventSubscription
    ) {
      this.approvals = this.approvals.filter(
        (p) => p.agentId !== payload.agentId || object(p.request).id !== payload.requestId,
      );
      return;
    }
    if (!reply) return;
    if (
      message.type !== reply.type ||
      (reply.module !== undefined && payload.module !== reply.module) ||
      (reply.operation !== undefined && payload.operation !== reply.operation)
    ) {
      this.finish(
        id,
        undefined,
        new NativeFailure("conflict", "Response type/module/operation mismatch"),
      );
      return;
    }
    this.finish(id, payload);
  }
}
