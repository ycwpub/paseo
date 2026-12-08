import type { AgentStreamEvent } from "../agent/agent-sdk-types.js";
import { NativeUsageSampleSchema } from "./native-usage-sample.js";

/** Snapshot only internal evidence; leave UI usage and other provider payloads unchanged. */
export function freezeAgentAccountingSample(event: AgentStreamEvent): AgentStreamEvent {
  if (!("accountingSample" in event)) return event;
  const descriptors = Object.getOwnPropertyDescriptors(event);
  const enumerable = descriptors.accountingSample?.enumerable ?? false;
  delete descriptors.accountingSample;
  const snapshot = Object.defineProperties({}, descriptors) as typeof event;
  Object.defineProperty(snapshot, "accountingSample", {
    value: undefined,
    writable: true,
    configurable: true,
    enumerable,
  });
  try {
    const parsed = NativeUsageSampleSchema.safeParse(event.accountingSample);
    if (parsed.success) snapshot.accountingSample = parsed.data;
  } catch {
    // Unreadable provider evidence is unknown coverage, not a failed Agent operation.
  }
  return snapshot;
}
