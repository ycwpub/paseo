import { describe, expect, it } from "vitest";
import { resolveFocusedDraftIdentity } from "./focused-draft-identity";

describe("resolveFocusedDraftIdentity", () => {
  it("does not resolve a draft for a missing or non-draft tab", () => {
    expect(resolveFocusedDraftIdentity(null, "host-1")).toEqual({ id: null, key: null });
    expect(
      resolveFocusedDraftIdentity({ target: { kind: "agent", agentId: "agent-1" } }, "host-1"),
    ).toEqual({ id: null, key: null });
  });

  it("uses the host-scoped draft key without an agent id", () => {
    expect(
      resolveFocusedDraftIdentity({ target: { kind: "draft", draftId: "draft-1" } }, "host-1"),
    ).toEqual({ id: "draft-1", key: "draft:host-1:draft-1" });
  });

  it("keeps an empty draft id without looking up an empty key", () => {
    expect(
      resolveFocusedDraftIdentity({ target: { kind: "draft", draftId: "" } }, "host-1"),
    ).toEqual({ id: "", key: null });
  });
});
