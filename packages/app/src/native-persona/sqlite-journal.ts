import type { SQLiteDatabase } from "expo-sqlite";
import {
  DeviceToolReceiptSchema,
  deviceToolCanonicalJson,
  type DeviceToolReceipt,
} from "../../../protocol/src/device-tools.js";
import { NativeHostClaimSchema as DeviceToolClaimSchema } from "../../../protocol/src/persona-rpc.js";
import type { ExecutionJournal, JournalEntry } from "./executor.js";

interface Row {
  claim: string;
  result_id: string;
  receipt: string | null;
  acknowledged: number;
}
function decode(row: Row): JournalEntry {
  return {
    claim: DeviceToolClaimSchema.parse(JSON.parse(row.claim)),
    resultId: row.result_id,
    receipt: row.receipt ? DeviceToolReceiptSchema.parse(JSON.parse(row.receipt)) : null,
    acknowledged: row.acknowledged === 1,
  };
}
/** Use a dedicated device database. ACK tombstones prevent duplicate execution after reconnect. */
export class SQLitePersonaJournal implements ExecutionJournal {
  constructor(
    private db: SQLiteDatabase,
    private ownerId: string,
    private deviceId: string,
  ) {}
  async initialize(): Promise<void> {
    await this.db.execAsync(`PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS persona_native_journal (
        owner_id TEXT NOT NULL, device_id TEXT NOT NULL, key TEXT NOT NULL,
        claim TEXT NOT NULL, result_id TEXT NOT NULL, receipt TEXT, acknowledged INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(owner_id, device_id, key));`);
  }
  async reserve(key: string, entry: JournalEntry): Promise<JournalEntry | null> {
    if (entry.claim.ownerId !== this.ownerId || entry.claim.deviceId !== this.deviceId)
      throw new Error("Journal identity mismatch");
    const result = await this.db.runAsync(
      "INSERT OR IGNORE INTO persona_native_journal(owner_id,device_id,key,claim,result_id) VALUES (?,?,?,?,?)",
      this.ownerId,
      this.deviceId,
      key,
      deviceToolCanonicalJson(entry.claim),
      entry.resultId,
    );
    if (result.changes) return null;
    const row = await this.db.getFirstAsync<Row>(
      "SELECT * FROM persona_native_journal WHERE owner_id=? AND device_id=? AND key=?",
      this.ownerId,
      this.deviceId,
      key,
    );
    if (!row) throw new Error("Native journal reservation missing");
    return decode(row);
  }
  async finish(key: string, receipt: DeviceToolReceipt): Promise<void> {
    const encoded = deviceToolCanonicalJson(DeviceToolReceiptSchema.parse(receipt));
    const result = await this.db.runAsync(
      "UPDATE persona_native_journal SET receipt=? WHERE owner_id=? AND device_id=? AND key=? AND (receipt IS NULL OR receipt=?)",
      encoded,
      this.ownerId,
      this.deviceId,
      key,
      encoded,
    );
    if (!result.changes) throw new Error("Conflicting native receipt");
  }
  async pending(): Promise<JournalEntry[]> {
    return (
      await this.db.getAllAsync<Row>(
        "SELECT * FROM persona_native_journal WHERE owner_id=? AND device_id=? AND acknowledged=0 ORDER BY rowid",
        this.ownerId,
        this.deviceId,
      )
    ).map(decode);
  }
  async acknowledge(key: string): Promise<void> {
    await this.db.runAsync(
      "UPDATE persona_native_journal SET acknowledged=1 WHERE owner_id=? AND device_id=? AND key=? AND receipt IS NOT NULL",
      this.ownerId,
      this.deviceId,
      key,
    );
  }
}
