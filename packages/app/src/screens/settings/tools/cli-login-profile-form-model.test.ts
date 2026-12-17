import { describe, expect, it, vi } from "vitest";
import { createBytedcliLoginProfile } from "@getpaseo/protocol/tools/cli-login-profiles";
import { openCliLoginProfileForm } from "./cli-login-profile-form-model";
import { cliLoginStatusBadgeKey, type CliLoginProfileGateway } from "./cli-login-profiles-model";

function open(supported = true, profile?: ReturnType<typeof createBytedcliLoginProfile>) {
  const save = vi
    .fn()
    .mockImplementation(async (savedProfile) => ({ profile: savedProfile, error: null }));
  const gateway = { saveCliLoginProfile: save } as unknown as CliLoginProfileGateway;
  return {
    model: openCliLoginProfileForm({
      serverId: "s",
      gateway,
      connected: true,
      bytedcliSupported: supported,
      customAdaptersSupported: supported,
      profile,
    }),
    save,
    gateway,
  };
}
describe("manual CLI login form", () => {
  it("keeps an explicitly selected built-in adapter when its executable changes", async () => {
    const { model, save } = open(true, createBytedcliLoginProfile());
    expect(model.getState().fields.adapter).toBe("bytedcli");
    model.setField("command", "/custom/bytedcli");
    expect(await model.save()).toBe(true);
    expect(save).toHaveBeenCalledWith(createBytedcliLoginProfile("/custom/bytedcli"));
  });
  it("starts with blank fields and saves manually entered bytedcli commands without an adapter", async () => {
    const { model, save } = open();
    expect(model.getState().fields).toEqual({
      adapter: "generic",
      customAdapterName: "",
      customAdapterCode: "",
      id: "",
      name: "",
      command: "",
      statusArgs: "",
      loginArgs: "",
      refreshArgs: "",
      credentialArgs: "",
    });
    expect(model.getState().canSave).toBe(false);
    model.setField("id", "bytedcli");
    model.setField("name", "bytedcli");
    model.setField("command", "/local/bin/bytedcli");
    model.setField("statusArgs", "auth status --json");
    model.setField("adapter", "generic");
    model.setField("loginArgs", "auth login");
    model.setField("refreshArgs", "auth refresh");
    model.setField("credentialArgs", "auth token --json");
    expect(model.getState().canSave).toBe(true);
    expect(await model.save()).toBe(true);
    expect(save).toHaveBeenCalledWith({
      id: "bytedcli",
      name: "bytedcli",
      command: "/local/bin/bytedcli",
      statusArgs: ["auth", "status", "--json"],
      loginArgs: ["auth", "login"],
      refreshArgs: ["auth", "refresh"],
      credentialArgs: ["auth", "token", "--json"],
    });
  });
  it("blocks unchanged legacy adapters on old hosts but permits editing into manual commands", async () => {
    const { model, save } = open(false, createBytedcliLoginProfile());
    expect(model.getState()).toMatchObject({ canSave: false, unsupported: true });
    expect(await model.save()).toBe(false);
    expect(save).not.toHaveBeenCalled();
    model.setField("adapter", "generic");
    model.setField("loginArgs", "auth login");
    expect(model.getState()).toMatchObject({ canSave: true, unsupported: false });
    await model.save();
    expect(save.mock.calls[0][0]).toMatchObject({ loginArgs: ["auth", "login"] });
    expect(save.mock.calls[0][0]).not.toHaveProperty("adapter");
  });
  it("preserves a legacy adapter when only its name changes and reacts to host capability changes", async () => {
    const profile = { ...createBytedcliLoginProfile(), id: "internal", name: "Internal CLI" };
    const { model, save, gateway } = open(true, profile);
    model.setField("id", "changed");
    model.setField("name", "Renamed CLI");
    expect(await model.save()).toBe(true);
    expect(save).toHaveBeenCalledWith({ ...profile, name: "Renamed CLI" });
    model.applyRuntime({ connected: true, gateway, bytedcliSupported: false });
    expect(model.getState()).toMatchObject({ canSave: false, unsupported: true });
  });
  it.each(["statusArgs", "loginArgs", "refreshArgs", "credentialArgs"] as const)(
    "locks built-in %s until the user explicitly selects generic",
    async (field) => {
      const { model, save } = open(true, createBytedcliLoginProfile());
      const original = model.getState().fields[field];
      model.setField(field, "custom operation");
      expect(model.getState().fields[field]).toBe(original);
      model.setField("adapter", "generic");
      model.setField(field, "custom operation");
      expect(model.getState().fields[field]).toBe("custom operation");
      expect(await model.save()).toBe(true);
      expect(save.mock.calls[0][0]).not.toHaveProperty("adapter");
      expect(save.mock.calls[0][0][field]).toEqual(["custom", "operation"]);
    },
  );
  it("restores legacy execution when edited arguments are changed back before saving", async () => {
    const { model, gateway } = open(true, {
      ...createBytedcliLoginProfile(),
      id: "internal",
      name: "Internal CLI",
    });
    const originalArgs = model.getState().fields.loginArgs;
    model.setField("adapter", "generic");
    model.setField("loginArgs", "auth login");
    model.setField("loginArgs", originalArgs);
    model.setField("adapter", "bytedcli");
    expect(model.getState().fields).toMatchObject({ id: "internal", name: "Internal CLI" });
    model.applyRuntime({ connected: true, gateway, bytedcliSupported: false });
    expect(model.getState()).toMatchObject({ canSave: false, unsupported: true });
  });
  it("restores manual argument drafts when switching back from the built-in adapter", () => {
    const { model } = open();
    model.setField("statusArgs", "custom status");
    model.setField("loginArgs", "custom login");
    model.setField("adapter", "bytedcli");
    expect(model.getState()).toMatchObject({
      argsLocked: true,
      fields: { command: "bytedcli", statusArgs: "--no-auto-upgrade --json auth status" },
    });
    model.setField("adapter", "custom");
    expect(model.getState()).toMatchObject({
      argsLocked: false,
      fields: { statusArgs: "custom status", loginArgs: "custom login" },
    });
  });
  it("validates custom fields and persists the chosen mode without a built-in adapter", async () => {
    const { adapter: _, ...generic } = createBytedcliLoginProfile();
    const { model, save, gateway } = open(true, generic);
    model.setField("adapter", "custom");
    expect(model.getState().errors).toMatchObject({
      customAdapterName: "required",
      customAdapterCode: "required",
    });
    model.setField("customAdapterName", " 公司 CLI ");
    model.setField("customAdapterCode", " console.log('{}') ");
    expect(model.getState().canSave).toBe(true);
    model.applyRuntime({ connected: true, gateway, customAdaptersSupported: false });
    expect(model.getState()).toMatchObject({ canSave: false, unsupported: true });
    expect(await model.save()).toBe(false);
    model.applyRuntime({ connected: true, gateway, customAdaptersSupported: true });
    expect(await model.save()).toBe(true);
    expect(save).toHaveBeenCalledWith({
      ...generic,
      customAdapter: { name: "公司 CLI", code: "console.log('{}')" },
    });
    const reopened = open(true, save.mock.calls[0][0]).model;
    expect(reopened.getState().fields).toMatchObject({
      adapter: "custom",
      customAdapterName: "公司 CLI",
      customAdapterCode: "console.log('{}')",
    });
    model.setField("adapter", "generic");
    expect(await model.save()).toBe(true);
    expect(save.mock.calls[1][0]).not.toHaveProperty("customAdapter");
  });
});
it("updates explicit login state after every operation, retaining generic exit-code semantics", () => {
  const base = { exitCode: 0, stdout: "", stderr: "", error: null };
  expect(cliLoginStatusBadgeKey({ ...base, operation: "login", loginState: "pending" })).toBe(
    "statusPending",
  );
  expect(
    cliLoginStatusBadgeKey({ ...base, operation: "refresh", loginState: "authenticated" }),
  ).toBe("statusOk");
  expect(
    cliLoginStatusBadgeKey({ ...base, operation: "credential", loginState: "unauthenticated" }),
  ).toBe("statusLoggedOut");
  expect(cliLoginStatusBadgeKey({ ...base, operation: "status", loginState: "unknown" })).toBe(
    "statusUnknown",
  );
  expect(cliLoginStatusBadgeKey({ ...base, operation: "status" })).toBe("statusOk");
  expect(cliLoginStatusBadgeKey({ ...base, operation: "login" })).toBe("statusUnknown");
});
