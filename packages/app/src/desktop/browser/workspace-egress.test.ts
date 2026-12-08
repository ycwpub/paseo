import { afterEach, describe, expect, it, vi } from "vitest";
import type { DesktopBrowserBridge } from "../host";
import { prepareBrowserWorkspaceEgress } from "./resident-webviews";

const host = vi.hoisted(() => ({ browser: undefined as DesktopBrowserBridge | undefined }));
vi.mock("@/desktop/host", () => ({ getDesktopHost: () => host }));
afterEach(() => {
  host.browser = undefined;
});
const input = { browserId: "browser", workspaceId: "workspace", serverId: "server" };

describe("public workspace egress preparation", () => {
  it("keeps the original profile bridge when optional preparation is absent", async () => {
    const browser = { profilePartition: "persist:original", registerAttachedBrowser: vi.fn() };
    expect(await prepareBrowserWorkspaceEgress(input, browser)).toBe(browser);
  });

  it("uses the default desktop bridge and preserves input and registration identity", async () => {
    const registerAttachedBrowser = vi.fn();
    const prepareEgress = vi.fn(async () => "persist:workspace");
    host.browser = { profilePartition: "persist:original", registerAttachedBrowser, prepareEgress };
    const profile = await prepareBrowserWorkspaceEgress(input);
    expect(prepareEgress).toHaveBeenCalledExactlyOnceWith(input);
    expect(profile).toEqual({ profilePartition: "persist:workspace", registerAttachedBrowser });
    expect(registerAttachedBrowser).not.toHaveBeenCalled();
  });

  it("rejects unavailable profiles without invoking preparation", async () => {
    const prepareEgress = vi.fn();
    for (const browser of [
      undefined,
      { prepareEgress },
      { profilePartition: "temporary", registerAttachedBrowser: vi.fn(), prepareEgress },
      { profilePartition: "persist:profile", prepareEgress },
    ]) {
      await expect(prepareBrowserWorkspaceEgress(input, browser)).rejects.toThrow(
        "Electron browser profile bridge is unavailable",
      );
    }
    expect(prepareEgress).not.toHaveBeenCalled();
  });

  it("propagates preparation errors unchanged", async () => {
    const failure = new Error("workspace rejected");
    await expect(
      prepareBrowserWorkspaceEgress(input, {
        profilePartition: "persist:original",
        registerAttachedBrowser: vi.fn(),
        prepareEgress: async () => {
          throw failure;
        },
      }),
    ).rejects.toBe(failure);
  });
});
