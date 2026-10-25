import { describe, expect, it } from "vitest";
import { detectProjectExternalProxyCapability } from "./project-network-platform.js";

describe("Host external proxy platform", () => {
  it("keeps the Debian and VE Linux platform gate", async () => {
    expect(
      await detectProjectExternalProxyCapability({
        platform: "linux",
        readOsRelease: () => "ID=velinux",
      }),
    ).toEqual({ available: true, reason: "" });
    expect(
      await detectProjectExternalProxyCapability({
        platform: "linux",
        readOsRelease: () => "ID=ubuntu",
      }),
    ).toMatchObject({ available: false });
  });

  it("advertises macOS only after its enforcement self-check passes", async () => {
    expect(
      await detectProjectExternalProxyCapability({
        platform: "darwin",
        inspectMac: async () => ({ available: false, reason: "failed" }),
      }),
    ).toEqual({ available: false, reason: "failed" });
    expect(
      await detectProjectExternalProxyCapability({
        platform: "darwin",
        inspectMac: async () => ({ available: true, reason: "" }),
      }),
    ).toEqual({ available: true, reason: "" });
  });
});
