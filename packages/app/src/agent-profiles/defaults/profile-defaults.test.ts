import { describe, expect, it, vi } from "vitest";
import type { AgentProfile } from "@getpaseo/protocol/messages";
vi.mock("@react-native-async-storage/async-storage", () => ({ default: {} }));
import { ProfileDefaultPreferencesService } from "./profile-default-store";
import {
  resolveProfileDefault,
  rememberProfileSelection,
  setProfileDefault,
} from "./profile-defaults";

const profiles: AgentProfile[] = [
  { id: "a", name: "A", provider: "codex", model: "m1" },
  { id: "b", name: "B", provider: "claude", model: "m2" },
];

describe("Profile assistant defaults", () => {
  it("persists fixed identity in the feature preference store and isolates hosts", async () => {
    let stored: unknown = null;
    const storage = {
      read: async () => stored,
      write: async (value: unknown) => {
        stored = value;
      },
    };
    const service = new ProfileDefaultPreferencesService(storage);
    await service.update((current) =>
      setProfileDefault(current, "host1", { mode: "fixed", fixedProfileId: "a" }, profiles),
    );
    await service.update((current) => rememberProfileSelection(current, "host1", "b", profiles));
    const loaded = await new ProfileDefaultPreferencesService(storage).load();
    expect(await service.load()).toEqual(loaded);
    expect(loaded.profileDefaultsByServer?.host1).toMatchObject({
      mode: "fixed",
      fixedProfileId: "a",
      lastProfileId: "b",
    });
    expect(resolveProfileDefault(loaded, "host1", profiles, ["codex", "claude"])?.id).toBe("a");
    expect(resolveProfileDefault(loaded, "host2", profiles, ["codex", "claude"])).toBeNull();
  });

  it("remember-last follows the latest valid Profile without changing fixed settings", () => {
    let current = setProfileDefault({}, "host", { mode: "remember-last" }, profiles);
    current = rememberProfileSelection(current, "host", "a", profiles);
    current = rememberProfileSelection(current, "host", "b", profiles);
    expect(resolveProfileDefault(current, "host", profiles, ["claude"])?.id).toBe("b");
    expect(rememberProfileSelection(current, "host", "removed", profiles)).toBe(current);
  });

  it("falls back deterministically when the selected Profile was removed or its provider is unavailable", () => {
    const current = setProfileDefault({}, "host", { mode: "fixed", fixedProfileId: "b" }, profiles);
    expect(resolveProfileDefault(current, "host", profiles, ["codex"])?.id).toBe("a");
    expect(resolveProfileDefault(current, "host", [profiles[0]], ["codex"])?.id).toBe("a");
    expect(resolveProfileDefault(current, "host", [], ["codex"])).toBeNull();
    expect(resolveProfileDefault(current, "host", profiles, [])).toBeNull();
    expect(
      setProfileDefault({}, "host", { mode: "fixed", fixedProfileId: "bad" }, profiles),
    ).toEqual({});
  });
  it("serializes writes, preserves other Hosts, and does not publish a failed write", async () => {
    let stored: unknown = {};
    const write = vi.fn(async (value: unknown) => {
      stored = value;
    });
    const service = new ProfileDefaultPreferencesService({ read: async () => stored, write });
    write.mockRejectedValueOnce(new Error("disk full"));
    await expect(
      service.update((current) =>
        setProfileDefault(current, "failed", { mode: "fixed", fixedProfileId: "a" }, profiles),
      ),
    ).rejects.toThrow("disk full");
    expect(service.getSnapshot().preferences).toEqual({});
    await Promise.all([
      service.update((current) => rememberProfileSelection(current, "one", "a", profiles)),
      service.update((current) => rememberProfileSelection(current, "two", "b", profiles)),
    ]);
    expect(service.getSnapshot().preferences.profileDefaultsByServer).toMatchObject({
      one: { lastProfileId: "a" },
      two: { lastProfileId: "b" },
    });
  });
  it("recovers from a first storage read failure on retry and update", async () => {
    const read = vi
      .fn()
      .mockRejectedValueOnce(new Error("temporarily unavailable"))
      .mockResolvedValue({});
    const service = new ProfileDefaultPreferencesService({ read, write: async () => {} });
    await expect(service.load()).rejects.toThrow("temporarily unavailable");
    await service.update((current) => rememberProfileSelection(current, "host", "a", profiles));
    expect(read).toHaveBeenCalledTimes(2);
    expect(await service.load()).toMatchObject({
      profileDefaultsByServer: { host: { lastProfileId: "a" } },
    });
  });
});
