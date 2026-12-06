import { expect, test, vi } from "vitest";
import type { AgentSession } from "./agent-sdk-types.js";
import { wrapSessionProvider } from "./provider-registry.js";
import { createStub } from "../test-utils/class-mocks.js";

test("custom providers forward feature values and mutations", async () => {
  const setFeature = vi.fn(async () => undefined);
  const inner = createStub<AgentSession>({ features: [], setFeature });
  const wrapped = wrapSessionProvider("custom-claude", inner);
  expect(wrapped.features).toBe(inner.features);
  await wrapped.setFeature?.("fast_mode", true);
  expect(setFeature).toHaveBeenCalledWith("fast_mode", true);
});
