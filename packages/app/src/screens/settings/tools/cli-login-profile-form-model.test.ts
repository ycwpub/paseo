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
      profile,
    }),
    save,
    gateway,
  };
}
describe("bytedcli preset form", () => {
  it("fills official commands and saves the explicit adapter with an editable CLI path", async () => {
    const { model, save } = open();
    model.setPreset("bytedcli");
    expect(model.getState().canSave).toBe(true);
    model.setField("command", "/local/bin/bytedcli");
    model.setField("loginArgs", "wrong");
    expect(await model.save()).toBe(true);
    expect(save).toHaveBeenCalledWith(createBytedcliLoginProfile("/local/bin/bytedcli"));
  });
  it("blocks native save on old hosts but permits generic profiles", async () => {
    const { model, save } = open(false);
    model.setPreset("bytedcli");
    expect(model.getState()).toMatchObject({ canSave: false, unsupported: true });
    expect(await model.save()).toBe(false);
    expect(save).not.toHaveBeenCalled();
    model.setPreset("custom");
    expect(model.getState().canSave).toBe(true);
    await model.save();
    expect(save.mock.calls[0][0]).not.toHaveProperty("adapter");
  });
  it("preserves a profile's identity on conversion and reacts to host capability changes", () => {
    const { model, gateway } = open(true, {
      ...createBytedcliLoginProfile(),
      id: "internal",
      name: "Internal CLI",
    });
    expect(model.getState().preset).toBe("bytedcli");
    model.setPreset("custom");
    model.setPreset("bytedcli");
    expect(model.getState().fields).toMatchObject({ id: "internal", name: "Internal CLI" });
    model.applyRuntime({ connected: true, gateway, bytedcliSupported: false });
    expect(model.getState().canSave).toBe(false);
  });
  it("replaces script commands when selecting the built-in preset", () => {
    const { model } = open();
    model.setField("command", "/local/node");
    model.setField("statusArgs", "custom-script.mjs status");
    model.setPreset("bytedcli");
    expect(model.getState().fields.command).toBe("bytedcli");
    expect(model.getState().fields.statusArgs).toBe("--no-auto-upgrade --json auth status");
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
