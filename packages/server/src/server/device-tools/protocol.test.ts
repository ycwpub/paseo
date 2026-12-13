import { describe, expect, it } from "vitest";
import {
  DeviceRegistrationSchema,
  DeviceToolCallSchema,
  DeviceToolReceiptSchema,
  DeviceToolClaimSchema,
  DeviceToolCapabilitiesSchema,
  DeviceToolsDispatchSchema,
  DeviceToolReceiptAckSchema,
  isDeviceToolWrite,
} from "../../../../protocol/src/device-tools.js";

describe("strict independent device tool protocol", () => {
  it("defaults registration to deny and rejects owner spoofing", () => {
    expect(DeviceRegistrationSchema.parse({ name: "Phone", platform: "ios" }).capabilities).toEqual(
      [],
    );
    expect(
      DeviceRegistrationSchema.safeParse({ name: "Phone", platform: "ios", ownerId: "victim" })
        .success,
    ).toBe(false);
  });

  it("classifies writes from the closed catalog, not client flags", () => {
    expect(isDeviceToolWrite("clipboard.write")).toBe(true);
    expect(isDeviceToolWrite("contacts.search")).toBe(false);
    expect(
      DeviceToolCallSchema.safeParse({ tool: "clipboard.read", args: {}, write: false }).success,
    ).toBe(false);
    expect(DeviceToolCallSchema.safeParse({ tool: "invented.exec", args: {} }).success).toBe(false);
    expect(DeviceToolCallSchema.safeParse({ tool: "clipboard.write", args: {} }).success).toBe(
      false,
    );
    expect(
      DeviceToolCallSchema.safeParse({
        tool: "clipboard.write",
        args: { text: "hi", ownerId: "victim" },
      }).success,
    ).toBe(false);
  });

  it("rejects invalid typed native parameters and forged receipt metadata", () => {
    expect(
      DeviceToolCallSchema.safeParse({
        tool: "calendar.create",
        args: { title: "Meeting", start: 20, end: 10 },
      }).success,
    ).toBe(false);
    expect(
      DeviceToolCallSchema.safeParse({ tool: "location.current", args: { accuracy: "infinite" } })
        .success,
    ).toBe(false);
    expect(
      DeviceToolReceiptSchema.safeParse({
        resultId: "r",
        requestId: "q",
        revision: 1,
        claimId: "c",
        status: "succeeded",
        output: null,
        ownerId: "victim",
      }).success,
    ).toBe(false);
  });

  it("rejects missing write confirmation and forged dispatch actions", () => {
    const claim = {
      requestId: "q",
      revision: 1,
      claimId: "c",
      ownerId: "alice",
      deviceId: "phone",
      registrationRevision: 1,
      agentId: "a",
      permissionId: "p",
      deadline: 1000,
      call: { tool: "clipboard.write", args: { text: "hi" } },
      confirmed: false,
    };
    expect(DeviceToolClaimSchema.safeParse(claim).success).toBe(false);
    expect(DeviceToolsDispatchSchema.safeParse({ action: "recoverOnStartup" }).success).toBe(false);
    expect(DeviceToolsDispatchSchema.safeParse({ action: "claim", ownerId: "bob" }).success).toBe(
      false,
    );
    expect(DeviceToolsDispatchSchema.safeParse({ action: "claim" }).success).toBe(true);
  });

  it("validates capability revisions, duplicate toggles, deadlines and ACK identity", () => {
    expect(
      DeviceToolCapabilitiesSchema.safeParse({ deviceId: "phone", revision: 0, capabilities: [] })
        .success,
    ).toBe(false);
    expect(
      DeviceToolCapabilitiesSchema.safeParse({
        deviceId: "phone",
        revision: 1,
        capabilities: ["clipboard.read", "clipboard.read"],
      }).success,
    ).toBe(false);
    expect(
      DeviceToolReceiptAckSchema.safeParse({
        resultId: "r",
        requestId: "q",
        revision: 1,
        claimId: "c",
      }).success,
    ).toBe(false);
    expect(
      DeviceToolCallSchema.safeParse({ tool: "system.alarm", args: { at: Infinity, label: "Hi" } })
        .success,
    ).toBe(false);
  });
});
