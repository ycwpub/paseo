// 0x30/0x31 belong to host routing and compression; 0x40–0x4f belong to diff revisions.
export const HelperInstallOpcode = { Output: 0x50, Input: 0x51, Resize: 0x52 } as const;
export type HelperInstallOpcode = (typeof HelperInstallOpcode)[keyof typeof HelperInstallOpcode];
export interface HelperInstallFrame {
  opcode: HelperInstallOpcode;
  taskId: string;
  payload: Uint8Array;
}

const HEADER_BYTES = 37;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function decodeHelperInstallFrame(bytes: Uint8Array): HelperInstallFrame | null {
  if (bytes.length < HEADER_BYTES) return null;
  const opcode = bytes[0];
  if (
    opcode !== HelperInstallOpcode.Input &&
    opcode !== HelperInstallOpcode.Output &&
    opcode !== HelperInstallOpcode.Resize
  )
    return null;
  const taskId = new TextDecoder().decode(bytes.subarray(1, HEADER_BYTES));
  if (!ID_PATTERN.test(taskId)) return null;
  const payload = bytes.subarray(HEADER_BYTES);
  if (payload.length > (opcode === HelperInstallOpcode.Input ? 4096 : 65536)) return null;
  if (opcode === HelperInstallOpcode.Resize && payload.length !== 4) return null;
  return { opcode, taskId, payload };
}

export function encodeHelperInstallFrame(frame: HelperInstallFrame): Uint8Array {
  if (!ID_PATTERN.test(frame.taskId)) throw new Error("Invalid helper installation ID");
  const bytes = new Uint8Array(HEADER_BYTES + frame.payload.length);
  bytes[0] = frame.opcode;
  bytes.set(new TextEncoder().encode(frame.taskId), 1);
  bytes.set(frame.payload, HEADER_BYTES);
  if (!decodeHelperInstallFrame(bytes)) throw new Error("Invalid helper authorization frame");
  return bytes;
}
