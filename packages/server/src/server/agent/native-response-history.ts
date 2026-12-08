import { createHash } from "node:crypto";

export const NATIVE_RESPONSE_HISTORY_BYTES = 64 * 1024;
export const NATIVE_RESPONSE_HISTORY_CAPACITY = 16 * 1024;
const HASHES = 8;

export interface NativeResponseMembership {
  readonly saturated: boolean;
  mayHaveSeen(value: string): boolean;
}

/**
 * Fixed 64 KiB Bloom membership, eight SHA-256 lanes, at most 16,384 insertions.
 * No eviction or false negatives: possible matches are ambiguous, not identity
 * proof. Approximate false-positive probability at capacity is 0.0000058 for
 * independent IDs; saturation rejects every ID regardless of that estimate.
 */
export class NativeResponseHistory implements NativeResponseMembership {
  private bits = new Uint8Array(NATIVE_RESPONSE_HISTORY_BYTES);
  private additions = 0;

  get saturated(): boolean {
    return this.additions >= NATIVE_RESPONSE_HISTORY_CAPACITY;
  }

  get recordedCount(): number {
    return this.additions;
  }

  get byteLength(): number {
    return this.bits.byteLength;
  }

  mayHaveSeen(value: string): boolean {
    if (this.saturated) return true;
    return this.positions(value).every((bit) => (this.bits[bit >>> 3]! & (1 << (bit & 7))) !== 0);
  }

  add(value: string): void {
    if (this.mayHaveSeen(value)) return;
    for (const bit of this.positions(value)) this.bits[bit >>> 3]! |= 1 << (bit & 7);
    this.additions++;
  }

  snapshot(): NativeResponseMembership {
    const previous = new NativeResponseHistory();
    previous.bits.set(this.bits);
    previous.additions = this.additions;
    return previous;
  }

  private positions(value: string): number[] {
    const digest = createHash("sha256").update(value).digest();
    return Array.from(
      { length: HASHES },
      (_, index) => digest.readUInt32LE(index * 4) % (NATIVE_RESPONSE_HISTORY_BYTES * 8),
    );
  }
}
