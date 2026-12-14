import { describe, expect, test } from "vitest";
import { ProviderOverridesSchema } from "./provider-config.js";
import { MutableDaemonConfigPatchSchema, ServerInfoStatusPayloadSchema } from "./messages.js";
import { ProviderNativeSyncSupportSchema } from "./provider-model-management.js";
import { validateWSOutboundMessage } from "./validation/ws-outbound.js";

describe("ordinary model management protocol", () => {
  test("retains and validates selectable metadata in persisted overrides and config patches", () => {
    const providers = {
      "ark-old-codex": { selectable: false, enabled: true },
      "ark-main-codex": { selectable: true },
    };
    expect(ProviderOverridesSchema.parse(providers)).toEqual(providers);
    expect(MutableDaemonConfigPatchSchema.parse({ providers })).toEqual({ providers });
    const message = {
      type: "get_daemon_config_response",
      payload: { requestId: "selectable", config: { mcp: { injectIntoAgents: false }, providers } },
    };
    expect(validateWSOutboundMessage({ type: "session", message })).toMatchObject({
      success: true,
      data: { message: { payload: { config: { providers } } } },
    });
    expect(
      validateWSOutboundMessage({
        type: "session",
        message: {
          ...message,
          payload: {
            ...message.payload,
            config: { ...message.payload.config, providers: { alias: { selectable: "false" } } },
          },
        },
      }).success,
    ).toBe(false);
    expect(ProviderOverridesSchema.safeParse({ alias: { selectable: "false" } }).success).toBe(
      false,
    );
    expect(
      MutableDaemonConfigPatchSchema.safeParse({ providers: { alias: { selectable: 0 } } }).success,
    ).toBe(false);
  });

  test("retains labels and tombstones in provider overrides", () => {
    const providers = {
      claude: {
        modelLabels: { sonnet: "Daily coding" },
        excludedModels: ["haiku"],
        excluded: true,
      },
    };
    expect(ProviderOverridesSchema.parse(providers)).toEqual(providers);
    expect(MutableDaemonConfigPatchSchema.parse({ providers })).toEqual({ providers });
  });

  test("validates model management fields rather than accepting arbitrary passthrough values", () => {
    expect(
      MutableDaemonConfigPatchSchema.safeParse({
        providers: { claude: { modelLabels: { sonnet: 5 } } },
      }).success,
    ).toBe(false);
    expect(
      ProviderOverridesSchema.safeParse({
        claude: { excludedModels: [5] },
      }).success,
    ).toBe(false);
  });

  test("validates optional atomic model operations and preserves model metadata", () => {
    const providers = {
      claude: {
        addExcludedModels: ["haiku"],
        removeExcludedModels: ["sonnet"],
        addAdditionalModels: [{ id: "sonnet", label: "Sonnet", metadata: { retained: true } }],
      },
    };
    expect(MutableDaemonConfigPatchSchema.parse({ providers })).toEqual({ providers });
    const saved = { claude: { additionalModels: providers.claude.addAdditionalModels } };
    expect(ProviderOverridesSchema.parse(saved)).toEqual(saved);
    for (const field of ["addExcludedModels", "removeExcludedModels"] as const) {
      for (const value of [[5], [""], "sonnet"]) {
        expect(
          MutableDaemonConfigPatchSchema.safeParse({ providers: { claude: { [field]: value } } })
            .success,
        ).toBe(false);
      }
    }
    for (const value of [[{ id: "", label: "Sonnet" }], [{ id: "sonnet" }], "sonnet"]) {
      expect(
        MutableDaemonConfigPatchSchema.safeParse({
          providers: { claude: { addAdditionalModels: value } },
        }).success,
      ).toBe(false);
    }
  });

  test("retains the optional host capability and accepts older hosts", () => {
    const serverInfo = {
      status: "server_info",
      serverId: "host",
      version: "0.19.2",
      hostname: "host",
    };
    expect(
      ServerInfoStatusPayloadSchema.parse({
        ...serverInfo,
        features: { modelProviderManagement: true },
      }).features?.modelProviderManagement,
    ).toBe(true);
    expect(ServerInfoStatusPayloadSchema.safeParse(serverInfo).success).toBe(true);
  });

  test("unsupported native synchronization carries its source and requires a reason", () => {
    for (const source of ["builtin", "custom", "unknown"] as const) {
      expect(
        ProviderNativeSyncSupportSchema.parse({
          status: "unsupported",
          source,
          reason: "No native writer; Paseo only.",
        }),
      ).toMatchObject({ status: "unsupported", source });
    }
    expect(
      ProviderNativeSyncSupportSchema.safeParse({ status: "unsupported", source: "custom" })
        .success,
    ).toBe(false);
  });
});
