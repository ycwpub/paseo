import { maxBase64EncryptedPlaintextByteLength } from "./encrypted-channel.js";
import { protectedRecordByteLength } from "./protected-records.js";

/**
 * Largest plaintext that fits in `wireBytes` as a base64 text frame in either
 * mode. Callers size payloads before the mode is known, so take the tighter bound.
 */
export function maxSecuredPlaintextByteLength(wireBytes: number): number {
  const legacy = maxBase64EncryptedPlaintextByteLength(wireBytes);
  const base64Capacity = Math.floor(wireBytes / 4) * 3;
  let protectedBound = base64Capacity;
  while (protectedBound > 0 && protectedRecordByteLength(protectedBound) > base64Capacity) {
    protectedBound = base64Capacity - (protectedRecordByteLength(protectedBound) - protectedBound);
  }
  return Math.max(0, Math.min(legacy, protectedBound));
}
