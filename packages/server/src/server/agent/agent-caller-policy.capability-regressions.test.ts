import { describe, expect, test } from "vitest";
import { createAgentCallerPolicy } from "./agent-caller-policy.js";
import { PaseoToolInputError } from "./tools/types.js";

function unexpectedLookup(): never {
  throw new Error("Reserved label rejection must precede caller and provider lookups");
}

describe("Lark task protected caller labels", () => {
  test.each(["paseo.lark.botId", "paseo.lark.appId"])(
    "rejects an Agent attempting to forge %s",
    (key) => {
      const policy = createAgentCallerPolicy({
        callerAgentId: "agent-caller",
        agentManager: {
          getAgent: unexpectedLookup,
          effectiveOptionsFor: unexpectedLookup,
        },
        agentStorage: { get: unexpectedLookup },
        providerSnapshotManager: {
          classifyMode: unexpectedLookup,
          resolveCreateConfig: unexpectedLookup,
        },
      });

      // Both create_agent and update_agent use this admission policy.
      expect(() => policy.assertMutableLabels({ [key]: "spoof" })).toThrow(PaseoToolInputError);
    },
  );
});
