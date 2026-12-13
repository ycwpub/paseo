import { randomUUID } from "node:crypto";
import type { DaemonDatabase, WriteSql } from "../database/index.js";
import {
  DeviceRegistrationSchema,
  DeviceToolEnqueueSchema,
  DeviceToolReviseSchema,
  DeviceToolConfirmationSchema,
  DeviceToolClaimSchema,
  DeviceToolReceiptSchema,
  DeviceToolIdSchema,
  deviceToolCanonicalJson,
  isDeviceToolWrite,
  DeviceToolCapabilitiesSchema,
  type DeviceToolsScope,
  type DeviceToolClaim,
  type DeviceToolIdentity,
  type DeviceToolName,
  type DeviceToolRequest,
  type DeviceToolReceipt,
} from "../../../../protocol/src/device-tools.js";
import * as store from "./store.js";

export interface DeviceToolsAuthority {
  resolve(principal: string): DeviceToolIdentity | null;
  allowsScope(input: DeviceToolIdentity & { principal: string; scope: DeviceToolsScope }): boolean;
  allowsAgent(input: {
    ownerId: string;
    agentId: string;
    permissionId: string;
    tool: DeviceToolName;
  }): boolean;
}
export interface DeviceToolRequestView extends DeviceToolRequest {
  result: DeviceToolReceipt | null;
}
export class DeviceToolsService {
  private readonly online = new Map<string, { principal: string; connectionId: string }>();
  constructor(
    private readonly input: {
      database: DaemonDatabase;
      authority: DeviceToolsAuthority;
      clock: () => number;
    },
  ) {}

  /** Invoke once before accepting connections, not when constructing a second live service. */
  recoverOnStartup(): void {
    this.online.clear();
    this.input.database.write((sql) => {
      sql.run(
        "UPDATE device_tools_devices SET connection_id = NULL WHERE connection_id IS NOT NULL",
      );
    });
    this.sweepRequests({}, "Server restarted during execution");
  }

  private identity(
    principal: string,
    scope: DeviceToolsScope | "view",
    deviceRequired = false,
  ): DeviceToolIdentity {
    const identity = this.input.authority.resolve(principal);
    if (!identity) throw new Error("An authenticated principal is required");
    DeviceToolIdSchema.parse(identity.ownerId);
    if (identity.deviceId !== undefined) DeviceToolIdSchema.parse(identity.deviceId);
    if (deviceRequired && !identity.deviceId)
      throw new Error("An authenticated device is required");
    let requiredScope: DeviceToolsScope;
    if (scope === "view")
      requiredScope = identity.deviceId ? "device-tools:execute" : "device-tools:request";
    else requiredScope = scope;
    if (!this.input.authority.allowsScope({ ...identity, principal, scope: requiredScope }))
      throw new Error("Device tools scope denied");
    return identity;
  }
  private account(principal: string, scope: DeviceToolsScope = "device-tools:manage"): string {
    const identity = this.identity(principal, scope);
    if (identity.deviceId) throw new Error("An account principal is required");
    return identity.ownerId;
  }
  private activeDevice(sql: WriteSql, principal: string): store.StoredDevice {
    const identity = this.identity(principal, "device-tools:execute", true);
    const row = store.device(sql, identity.ownerId, identity.deviceId!);
    if (row.revoked) throw new Error("Device revoked");
    return row;
  }
  private isOnline(row: store.StoredDevice, principal?: string): boolean {
    const connection = this.online.get(row.device_id);
    const identity = connection ? this.input.authority.resolve(connection.principal) : null;
    return (
      !row.revoked &&
      Boolean(
        connection &&
        connection.connectionId === row.connection_id &&
        (principal === undefined || principal === connection.principal) &&
        identity?.ownerId === row.owner_id &&
        identity.deviceId === row.device_id &&
        this.input.authority.allowsScope({
          ...identity,
          principal: connection.principal,
          scope: "device-tools:execute",
        }),
      )
    );
  }
  private agentAllowed(
    r: Pick<DeviceToolRequest, "ownerId" | "agentId" | "permissionId" | "call">,
  ): boolean {
    return this.input.authority.allowsAgent({
      ownerId: r.ownerId,
      agentId: r.agentId,
      permissionId: r.permissionId,
      tool: r.call.tool,
    });
  }
  private invalidReason(r: DeviceToolRequest, row: store.StoredDevice): string | null {
    if (r.deadline <= this.input.clock()) return "Deadline expired";
    if (row.revoked || row.revision !== r.registrationRevision)
      return "Device registration revoked or revised";
    if (!store.registration(row).capabilities.includes(r.call.tool))
      return "Device capability disabled";
    if (!this.agentAllowed(r)) return "Original Agent permission revoked";
    return null;
  }
  private invalidateRequest(sql: WriteSql, r: DeviceToolRequest, reason: string): void {
    let state: DeviceToolRequest["state"] = reason === "Deadline expired" ? "expired" : "failed";
    if (r.state === "executing" && isDeviceToolWrite(r.call.tool)) state = "unknown";
    store.save(sql, { ...r, state, reason, confirmationId: null });
  }
  /** Parent timer invokes this to observe expiration/auth loss even without incoming traffic. */
  sweep(scope: store.RequestScope = {}): void {
    this.sweepRequests(scope, "Device authentication unavailable during execution");
  }
  private sweepRequests(scope: store.RequestScope, disconnectedReason: string): void {
    let afterSequence = 0;
    while (true) {
      const batch = this.input.database.write((sql) => {
        const requests = store.activeRequestBatch(sql, scope, afterSequence);
        const devices = new Map<string, store.StoredDevice>();
        for (const entry of requests) {
          let r = entry.request;
          const row = devices.get(r.deviceId) ?? store.device(sql, r.ownerId, r.deviceId);
          devices.set(r.deviceId, row);
          const connection = this.online.get(row.device_id);
          // Do not infer that another service's fenced connection is offline.
          if (
            row.connection_id === null ||
            (connection?.connectionId === row.connection_id && !this.isOnline(row))
          ) {
            r = store.disconnectRequest(sql, r, disconnectedReason);
          }
          if (!["pending", "confirmed", "executing"].includes(r.state)) continue;
          const reason = this.invalidReason(r, row);
          if (reason) this.invalidateRequest(sql, r, reason);
        }
        return { size: requests.length, last: requests.at(-1)?.sequence };
      });
      if (batch.size < store.REQUEST_BATCH_SIZE) return;
      afterSequence = batch.last!;
    }
  }

  register(principal: string, input: unknown) {
    const identity = this.identity(principal, "device-tools:execute", true);
    const registration = DeviceRegistrationSchema.parse(input);
    const result = this.input.database.write((sql) => {
      const old = sql.get<store.StoredDevice>(
        "SELECT * FROM device_tools_devices WHERE device_id = ?",
        identity.deviceId!,
      );
      if (old && old.owner_id !== identity.ownerId) throw new Error("Device not found");
      if (old?.revoked) throw new Error("Device revoked");
      if (old)
        store.invalidate(sql, identity.ownerId, identity.deviceId!, "Device registration revised");
      const enabled = old
        ? registration.capabilities.filter((tool) =>
            store.registration(old).capabilities.includes(tool),
          )
        : registration.capabilities;
      const effective = { ...registration, capabilities: enabled };
      const revision = (old?.revision ?? 0) + 1;
      sql.run(
        `INSERT INTO device_tools_devices(device_id,owner_id,registration,revision,updated_at,advertised) VALUES (?,?,?,?,?,?)
        ON CONFLICT(device_id) DO UPDATE SET registration=excluded.registration,revision=excluded.revision,updated_at=excluded.updated_at,advertised=excluded.advertised`,
        identity.deviceId!,
        identity.ownerId,
        deviceToolCanonicalJson(effective),
        revision,
        this.input.clock(),
        deviceToolCanonicalJson(registration.capabilities),
      );
      return { ...effective, ownerId: identity.ownerId, deviceId: identity.deviceId!, revision };
    });
    this.connect(principal);
    return result;
  }
  connect(principal: string): void {
    const connection = this.input.database.write((sql) => {
      const row = this.activeDevice(sql, principal);
      if (this.isOnline(row, principal))
        return { deviceId: row.device_id, connectionId: row.connection_id! };
      store.disconnectRequests(
        sql,
        row.owner_id,
        row.device_id,
        "Device connection replaced during execution",
      );
      const connectionId = randomUUID();
      sql.run(
        "UPDATE device_tools_devices SET connection_id = ? WHERE owner_id = ? AND device_id = ?",
        connectionId,
        row.owner_id,
        row.device_id,
      );
      return { deviceId: row.device_id, connectionId };
    });
    this.online.set(connection.deviceId, { principal, connectionId: connection.connectionId });
  }
  disconnect(principal: string): void {
    // Disconnect must still clean up after a scope is revoked or the token expires.
    const entry = [...this.online.entries()].find(
      ([, connection]) => connection.principal === principal,
    );
    if (!entry) return;
    const [deviceId, connection] = entry;
    this.input.database.write((sql) => {
      const row = sql.get<store.StoredDevice>(
        "SELECT * FROM device_tools_devices WHERE device_id = ? AND connection_id = ?",
        deviceId,
        connection.connectionId,
      );
      if (!row) return;
      sql.run("UPDATE device_tools_devices SET connection_id = NULL WHERE device_id = ?", deviceId);
      store.disconnectRequests(sql, row.owner_id, deviceId, "Device disconnected during execution");
    });
    this.online.delete(deviceId);
  }
  devices(principal: string) {
    const owner = this.account(principal);
    return this.input.database.read((sql) =>
      store.devices(sql, owner).map((row) => {
        const registration = store.registration(row);
        return {
          name: registration.name,
          platform: registration.platform,
          capabilities: registration.capabilities,
          deviceId: row.device_id,
          revision: row.revision,
          revoked: Boolean(row.revoked),
          primary: Boolean(row.is_primary),
          online: this.isOnline(row),
          advertisedCapabilities: DeviceRegistrationSchema.shape.capabilities.parse(
            JSON.parse(row.advertised),
          ),
        };
      }),
    );
  }
  setPrimary(principal: string, deviceId: string | null): void {
    const owner = this.account(principal);
    if (deviceId !== null) DeviceToolIdSchema.parse(deviceId);
    this.input.database.write((sql) => {
      if (deviceId && store.device(sql, owner, DeviceToolIdSchema.parse(deviceId)).revoked)
        throw new Error("Device revoked");
      sql.run("UPDATE device_tools_devices SET is_primary = 0 WHERE owner_id = ?", owner);
      if (deviceId)
        sql.run(
          "UPDATE device_tools_devices SET is_primary = 1 WHERE owner_id = ? AND device_id = ?",
          owner,
          deviceId,
        );
    });
  }
  setCapabilities(principal: string, input: unknown) {
    const owner = this.account(principal);
    const data = DeviceToolCapabilitiesSchema.parse(input);
    return this.input.database.write((sql) => {
      const row = store.device(sql, owner, data.deviceId);
      if (row.revoked) throw new Error("Device revoked");
      if (row.revision !== data.revision) throw new Error("Stale registration revision");
      const advertised = DeviceRegistrationSchema.shape.capabilities.parse(
        JSON.parse(row.advertised),
      );
      if (data.capabilities.some((tool) => !advertised.includes(tool)))
        throw new Error("Capability not advertised by device");
      const registration = { ...store.registration(row), capabilities: data.capabilities };
      const revision = row.revision + 1;
      sql.run(
        "UPDATE device_tools_devices SET registration = ?, revision = ?, updated_at = ? WHERE owner_id = ? AND device_id = ?",
        deviceToolCanonicalJson(registration),
        revision,
        this.input.clock(),
        owner,
        data.deviceId,
      );
      store.invalidate(sql, owner, data.deviceId, "Device capability revised");
      return { ...registration, deviceId: data.deviceId, revision };
    });
  }
  revoke(principal: string, deviceId: string): void {
    const owner = this.account(principal);
    this.input.database.write((sql) => {
      store.device(sql, owner, deviceId);
      sql.run(
        "UPDATE device_tools_devices SET revoked = 1, is_primary = 0, connection_id = NULL, revision = revision + 1 WHERE owner_id = ? AND device_id = ?",
        owner,
        DeviceToolIdSchema.parse(deviceId),
      );
      store.invalidate(sql, owner, deviceId, "Device revoked");
    });
    this.online.delete(deviceId);
  }

  enqueue(principal: string, input: unknown): DeviceToolRequest {
    const owner = this.account(principal, "device-tools:request");
    const data = DeviceToolEnqueueSchema.parse(input);
    this.sweep({ ownerId: owner });
    return this.input.database.write((sql) => {
      const previous = store.findRequest(sql, owner, data.requestId);
      if (previous) {
        const original = sql.get<{ original: string }>(
          "SELECT original FROM device_tools_requests WHERE owner_id = ? AND request_id = ?",
          owner,
          data.requestId,
        )!;
        if (original.original !== deviceToolCanonicalJson(data))
          throw new Error("Conflicting request ID");
        return previous;
      }
      if (data.deadline <= this.input.clock()) throw new Error("Deadline expired");
      if (!this.agentAllowed({ ...data, ownerId: owner }))
        throw new Error("Original Agent permission denied");
      const write = isDeviceToolWrite(data.call.tool);
      if (data.queueIfOffline && !write) throw new Error("Only writes may queue offline");
      const candidates = store
        .devices(sql, owner)
        .filter((d) => !d.revoked && store.registration(d).capabilities.includes(data.call.tool));
      const primary = candidates.find((d) => d.is_primary);
      let target: store.StoredDevice | undefined;
      if (data.deviceId) target = candidates.find((d) => d.device_id === data.deviceId);
      else if (primary && (write || this.isOnline(primary))) target = primary;
      else
        target =
          candidates.find((d) => this.isOnline(d)) ??
          (data.queueIfOffline ? candidates[0] : undefined);
      if (!target)
        throw new Error(candidates.length ? "Device offline" : "No opted-in device capability");
      if (!this.isOnline(target) && !data.queueIfOffline) throw new Error("Device offline");
      const r: DeviceToolRequest = {
        ...data,
        ownerId: owner,
        deviceId: target.device_id,
        registrationRevision: target.revision,
        revision: 1,
        state: "pending",
        confirmationId: null,
        claimId: null,
        createdAt: this.input.clock(),
        reason: null,
      };
      sql.run(
        "INSERT INTO device_tools_requests(owner_id,request_id,device_id,state,deadline,is_write,request,original) VALUES (?,?,?,?,?,?,?,?)",
        owner,
        r.requestId,
        r.deviceId,
        r.state,
        r.deadline,
        Number(write),
        deviceToolCanonicalJson(r),
        deviceToolCanonicalJson(data),
      );
      return r;
    });
  }
  get(principal: string, id: string): DeviceToolRequestView {
    const identity = this.identity(principal, "view");
    DeviceToolIdSchema.parse(id);
    this.sweep({ ...identity, requestId: id });
    return this.input.database.read((sql) => {
      const r = store.request(sql, identity.ownerId, id);
      if (identity.deviceId && identity.deviceId !== r.deviceId)
        throw new Error("Request not found");
      const result = store.result(sql, r);
      if (result && !this.agentAllowed(r)) throw new Error("Original Agent permission denied");
      return { ...r, result };
    });
  }
  /** Resolve the current tuple from the authorized request, never from a caller's result ID. */
  result(principal: string, id: string): DeviceToolReceipt | null {
    const identity = this.identity(principal, "view");
    DeviceToolIdSchema.parse(id);
    return this.input.database.read((sql) => {
      const r = store.request(sql, identity.ownerId, id);
      if (identity.deviceId && identity.deviceId !== r.deviceId)
        throw new Error("Request not found");
      if (!this.agentAllowed(r)) throw new Error("Original Agent permission denied");
      return store.result(sql, r);
    });
  }
  nextConfirmation(principal: string) {
    const identity = this.identity(principal, "device-tools:execute", true);
    this.sweep(identity);
    return this.input.database.write((sql) => {
      const row = this.activeDevice(sql, principal);
      if (!this.isOnline(row, principal)) return null;
      const r = store.firstWrite(sql, row.owner_id, row.device_id);
      if (!r || r.state !== "pending") return null;
      const reason = this.invalidReason(r, row);
      if (reason) {
        this.invalidateRequest(sql, r, reason);
        return null;
      }
      const confirmationId = r.confirmationId ?? randomUUID();
      store.save(sql, { ...r, confirmationId });
      return { requestId: r.requestId, revision: r.revision, confirmationId };
    });
  }
  confirm(principal: string, input: unknown): DeviceToolRequest {
    const data = DeviceToolConfirmationSchema.parse(input);
    const identity = this.identity(principal, "device-tools:execute", true);
    this.sweep(identity);
    return this.input.database.write((sql) => {
      const row = this.activeDevice(sql, principal);
      const r = store.request(sql, row.owner_id, data.requestId);
      if (r.deviceId !== row.device_id) throw new Error("Request not found");
      if (r.reason?.includes("Agent")) throw new Error("Original Agent permission revoked");
      if (
        !this.isOnline(row, principal) ||
        r.state !== "pending" ||
        r.revision !== data.revision ||
        r.confirmationId !== data.confirmationId ||
        store.firstWrite(sql, row.owner_id, row.device_id)?.requestId !== r.requestId
      )
        throw new Error("Stale confirmation");
      const reason = this.invalidReason(r, row);
      if (reason) throw new Error(reason);
      return store.save(sql, {
        ...r,
        state: data.allow ? "confirmed" : "failed",
        confirmationId: null,
        reason: data.allow ? null : "User denied",
      });
    });
  }
  claim(principal: string): DeviceToolClaim | null {
    const identity = this.identity(principal, "device-tools:execute", true);
    this.sweep(identity);
    return this.input.database.write((sql) => {
      const row = this.activeDevice(sql, principal);
      if (!this.isOnline(row, principal)) return null;
      const r = store.nextClaim(sql, row.owner_id, row.device_id);
      if (!r) return null;
      const reason = this.invalidReason(r, row);
      if (reason) {
        this.invalidateRequest(sql, r, reason);
        return null;
      }
      const claimId = randomUUID();
      store.save(sql, { ...r, state: "executing", claimId });
      return DeviceToolClaimSchema.parse({
        requestId: r.requestId,
        revision: r.revision,
        claimId,
        ownerId: r.ownerId,
        deviceId: r.deviceId,
        registrationRevision: r.registrationRevision,
        agentId: r.agentId,
        permissionId: r.permissionId,
        deadline: r.deadline,
        call: r.call,
        confirmed: isDeviceToolWrite(r.call.tool),
      });
    });
  }
  receipt(principal: string, input: unknown): DeviceToolRequest {
    const data = DeviceToolReceiptSchema.parse(input);
    const identity = this.identity(principal, "device-tools:result", true);
    return this.input.database.write((sql) => {
      const r = store.request(sql, identity.ownerId, data.requestId);
      if (r.deviceId !== identity.deviceId) throw new Error("Request not found");
      if (r.revision !== data.revision || r.claimId !== data.claimId)
        throw new Error("Stale result or claim");
      const encoded = deviceToolCanonicalJson(data);
      const old = sql.get<{ owner_id: string; device_id: string; receipt: string }>(
        "SELECT * FROM device_tools_results WHERE result_id = ?",
        data.resultId,
      );
      if (old) {
        if (
          old.owner_id !== identity.ownerId ||
          old.device_id !== identity.deviceId ||
          old.receipt !== encoded
        )
          throw new Error("Conflicting result ID");
        return r;
      }
      if (!["executing", "unknown"].includes(r.state)) throw new Error("Stale result or claim");
      sql.run(
        "INSERT INTO device_tools_results(result_id,owner_id,device_id,request_id,revision,claim_id,receipt) VALUES (?,?,?,?,?,?,?)",
        data.resultId,
        r.ownerId,
        r.deviceId,
        r.requestId,
        r.revision,
        data.claimId,
        encoded,
      );
      return store.save(sql, {
        ...r,
        state: data.status,
        reason: data.status === "succeeded" ? null : data.error.message,
      });
    });
  }
  reconcile(principal: string): DeviceToolRequest[] {
    const identity = this.identity(principal, "device-tools:result", true);
    this.sweep(identity);
    return this.input.database.read((sql) =>
      store.unknownRequests(sql, identity.ownerId, identity.deviceId!),
    );
  }
  cancel(principal: string, id: string): void {
    const owner = this.account(principal, "device-tools:request");
    DeviceToolIdSchema.parse(id);
    this.sweep({ ownerId: owner, requestId: id });
    this.input.database.write((sql) => {
      const r = store.request(sql, owner, id);
      if (["succeeded", "failed", "expired", "unknown"].includes(r.state)) return;
      store.save(sql, {
        ...r,
        state: r.state === "executing" && isDeviceToolWrite(r.call.tool) ? "unknown" : "failed",
        confirmationId: null,
        reason: "Canceled by owner",
      });
    });
  }
  revise(principal: string, input: unknown): DeviceToolRequest {
    const owner = this.account(principal, "device-tools:request");
    const data = DeviceToolReviseSchema.parse(input);
    this.sweep({ ownerId: owner, requestId: data.requestId });
    return this.input.database.write((sql) => {
      const r = store.request(sql, owner, data.requestId);
      if (r.revision !== data.revision || !["pending", "confirmed"].includes(r.state))
        throw new Error("Stale request revision; cancel or reconcile active execution");
      const row = store.device(sql, owner, r.deviceId);
      if (!store.registration(row).capabilities.includes(data.call.tool))
        throw new Error("No opted-in device capability");
      if (data.deadline <= this.input.clock()) throw new Error("Deadline expired");
      if (!this.agentAllowed({ ...r, call: data.call }))
        throw new Error("Original Agent permission denied");
      return store.save(sql, {
        ...r,
        call: data.call,
        deadline: data.deadline,
        revision: r.revision + 1,
        state: "pending",
        confirmationId: null,
      });
    });
  }
}
