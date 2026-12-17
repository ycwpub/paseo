import { describe, expect, it } from "vitest";
import { CliLoginProfileSchema, createBytedcliLoginProfile } from "./cli-login-profiles.js";
import {
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
  ServerInfoStatusPayloadSchema,
} from "../messages.js";

describe("native bytedcli login contract", () => {
  it("round-trips optional custom adapters without changing the built-in adapter enum", () => {
    const { adapter: _, ...generic } = createBytedcliLoginProfile();
    const profile = { ...generic, customAdapter: { name: "公司 CLI", code: "console.log('{}')" } };
    expect(CliLoginProfileSchema.parse(profile)).toEqual(profile);
    expect(
      SessionInboundMessageSchema.parse({
        type: "daemon.cli_login_profile.save.request",
        requestId: "custom",
        profile,
      }),
    ).toMatchObject({ profile });
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "s",
        features: { cliLoginCustomAdapters: true },
      }).features,
    ).toMatchObject({ cliLoginCustomAdapters: true });
    expect(
      CliLoginProfileSchema.safeParse({ ...profile, customAdapter: { name: "", code: "" } })
        .success,
    ).toBe(false);
  });
  it("keeps generic profiles compatible and opts into native parsing explicitly", () => {
    const native = createBytedcliLoginProfile();
    expect(native).toMatchObject({
      command: "bytedcli",
      adapter: "bytedcli",
      statusArgs: ["--no-auto-upgrade", "--json", "auth", "status"],
      loginArgs: ["--no-auto-upgrade", "--json", "auth", "login", "--begin"],
      refreshArgs: ["--no-auto-upgrade", "--json", "auth", "status", "--force-refresh"],
    });
    const { adapter: _, ...generic } = native;
    expect(CliLoginProfileSchema.parse(generic)).not.toHaveProperty("adapter");
    const request = {
      type: "daemon.cli_login_profile.save.request",
      requestId: "r",
      profile: native,
    };
    expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
    expect(CliLoginProfileSchema.safeParse({ ...native, adapter: "unknown" }).success).toBe(false);
  });
  it("retains optional login state in every operation response", () => {
    for (const operation of ["status", "login", "refresh", "credential"]) {
      for (const loginState of ["authenticated", "unauthenticated", "pending", "unknown"]) {
        const message = {
          type: "daemon.cli_login_profile.run.response",
          payload: {
            requestId: "r",
            id: "bytedcli",
            operation,
            result: { exitCode: 0, stdout: "", stderr: "", error: null, loginState },
            error: null,
          },
        };
        expect(SessionOutboundMessageSchema.parse(message)).toEqual(message);
      }
    }
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "s",
        features: { cliLoginBytedcli: true },
      }).features,
    ).toMatchObject({ cliLoginBytedcli: true });
    expect(
      ServerInfoStatusPayloadSchema.parse({ status: "server_info", serverId: "s", features: {} })
        .features,
    ).not.toHaveProperty("cliLoginBytedcli");
  });
});
