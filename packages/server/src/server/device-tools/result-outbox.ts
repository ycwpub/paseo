import {
  DeviceToolIdSchema,
  DeviceToolReceiptSchema,
  DeviceToolReceiptAckSchema,
  deviceToolCanonicalJson,
  type DeviceToolReceipt,
  type DeviceToolIdentity,
} from "../../../../protocol/src/device-tools.js";
import type { DaemonDatabase, SchemaModule } from "../database/index.js";
import type { DeviceToolsAuthority } from "./service.js";

/** May be installed in a separate device-side database; no server request tables required. */
export const deviceToolResultOutboxSchema: SchemaModule = {
  name: "device_tool_result_outbox",
  migrations: [
    {
      up(sql) {
        sql.exec(`
      CREATE TABLE device_tool_result_outbox (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, owner_id TEXT NOT NULL, device_id TEXT NOT NULL,
        result_id TEXT NOT NULL, request_id TEXT NOT NULL, revision INTEGER NOT NULL,
        claim_id TEXT NOT NULL, receipt TEXT NOT NULL, acknowledged INTEGER NOT NULL DEFAULT 0,
        UNIQUE(owner_id, device_id, result_id)
      );
      CREATE INDEX device_tool_result_outbox_pending ON device_tool_result_outbox(owner_id,device_id,acknowledged,sequence);
    `);
      },
    },
  ],
};
interface OutboxRow {
  receipt: string;
  request_id: string;
  revision: number;
  claim_id: string;
  acknowledged: number;
}

/** Receipt spool, not an executor. Keep ACK tombstones so re-staging never resends completed results. */
export class DeviceToolResultOutbox {
  constructor(
    private readonly input: { database: DaemonDatabase; authority: DeviceToolsAuthority },
  ) {}

  private device(principal: string): DeviceToolIdentity & { deviceId: string } {
    const identity = this.input.authority.resolve(principal);
    if (!identity) throw new Error("An authenticated principal is required");
    DeviceToolIdSchema.parse(identity.ownerId);
    if (!identity.deviceId) throw new Error("An authenticated device is required");
    DeviceToolIdSchema.parse(identity.deviceId);
    if (!this.input.authority.allowsScope({ ...identity, principal, scope: "device-tools:result" }))
      throw new Error("Device tools scope denied");
    return { ...identity, deviceId: identity.deviceId };
  }

  /** Persist BEFORE sending. Repeated result IDs must have byte-equivalent canonical contents. */
  stage(principal: string, input: unknown): DeviceToolReceipt {
    const identity = this.device(principal);
    const receipt = DeviceToolReceiptSchema.parse(input);
    const encoded = deviceToolCanonicalJson(receipt);
    return this.input.database.write((sql) => {
      const old = sql.get<OutboxRow>(
        "SELECT * FROM device_tool_result_outbox WHERE owner_id = ? AND device_id = ? AND result_id = ?",
        identity.ownerId,
        identity.deviceId,
        receipt.resultId,
      );
      if (old) {
        if (old.receipt !== encoded) throw new Error("Conflicting result ID");
        return receipt;
      }
      sql.run(
        "INSERT INTO device_tool_result_outbox(owner_id,device_id,result_id,request_id,revision,claim_id,receipt) VALUES (?,?,?,?,?,?,?)",
        identity.ownerId,
        identity.deviceId,
        receipt.resultId,
        receipt.requestId,
        receipt.revision,
        receipt.claimId,
        encoded,
      );
      return receipt;
    });
  }

  /** Retry these immutable receipts, never the underlying native operation. */
  pending(principal: string): DeviceToolReceipt[] {
    const identity = this.device(principal);
    return this.input.database.read((sql) =>
      sql
        .all<OutboxRow>(
          "SELECT * FROM device_tool_result_outbox WHERE owner_id = ? AND device_id = ? AND acknowledged = 0 ORDER BY sequence",
          identity.ownerId,
          identity.deviceId,
        )
        .map((row) => DeviceToolReceiptSchema.parse(JSON.parse(row.receipt))),
    );
  }

  /** Pass only an ACK received from the authenticated server, not arbitrary client input. */
  acknowledge(principal: string, input: unknown): boolean {
    const identity = this.device(principal);
    const ack = DeviceToolReceiptAckSchema.parse(input);
    if (ack.ownerId !== identity.ownerId || ack.deviceId !== identity.deviceId)
      throw new Error("ACK identity mismatch");
    return this.input.database.write((sql) => {
      const row = sql.get<OutboxRow>(
        "SELECT * FROM device_tool_result_outbox WHERE owner_id = ? AND device_id = ? AND result_id = ?",
        identity.ownerId,
        identity.deviceId,
        ack.resultId,
      );
      if (
        !row ||
        row.request_id !== ack.requestId ||
        row.revision !== ack.revision ||
        row.claim_id !== ack.claimId
      )
        throw new Error("Stale or mismatched ACK");
      if (row.acknowledged) return false;
      sql.run(
        "UPDATE device_tool_result_outbox SET acknowledged = 1 WHERE owner_id = ? AND device_id = ? AND result_id = ?",
        identity.ownerId,
        identity.deviceId,
        ack.resultId,
      );
      return true;
    });
  }
}
