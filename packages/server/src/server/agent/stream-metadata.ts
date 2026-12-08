import type { AgentStreamEvent } from "./agent-sdk-types.js";

const metadataKeys = ["accountingSample", "livenessEligible", "livenessProgressOrdinal"] as const;

/** Internal evidence survives owned copies without extending legacy public payloads. */
export function copyAgentStreamEvent<T extends AgentStreamEvent>(event: T, patch?: Partial<T>): T {
  const copy = { ...event, ...patch };
  for (const key of metadataKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(event, key);
    if (descriptor && !descriptor.enumerable && !(patch && key in patch)) {
      Object.defineProperty(copy, key, descriptor);
    }
  }
  return copy;
}

export function hideAgentStreamMetadata<T extends AgentStreamEvent>(
  event: T,
  keys: readonly (typeof metadataKeys)[number][],
): T {
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(event, key);
    if (descriptor) Object.defineProperty(event, key, { ...descriptor, enumerable: false });
  }
  return event;
}
