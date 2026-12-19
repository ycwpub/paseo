import { describe, expect, it } from "vitest";
import {
  buildSavePayload,
  createDefaultFormState,
  createEmptyRoute,
  createEmptyTarget,
  formFromStatus,
  moveDraft,
  validateForm,
} from "./model-aggregator-form";
import type { ModelAggregatorStatus } from "@getpaseo/protocol/model-aggregator";

function validForm() {
  const form = createDefaultFormState();
  const target = createEmptyTarget();
  target.id = "t1";
  target.name = "Ferry";
  target.baseUrl = "http://127.0.0.1:8790/v1";
  target.authKind = "none";
  target.secretRef = "target-t1-key";
  const route = createEmptyRoute("t1");
  route.id = "r1";
  route.match = "prefix";
  route.pattern = "ferry-";
  route.priority = "100";
  form.targets = [target];
  form.routes = [route];
  form.defaultTargetId = "t1";
  return form;
}

describe("aggregator form model", () => {
  it("builds a valid config and only includes freshly typed secrets", () => {
    const form = validForm();
    form.targets[0]!.authKind = "bearer";
    form.targets[0]!.secretInput = "sk-secret";
    const { config, secrets } = buildSavePayload(form);
    expect(config.port).toBe(8791);
    expect(config.targets[0]!.auth).toEqual({ type: "bearer", secretRef: "target-t1-key" });
    expect(config.routes[0]).toMatchObject({ pattern: "ferry-", priority: 100, targetId: "t1" });
    expect(secrets).toEqual({ "target-t1-key": "sk-secret" });
  });

  it("omits secrets when the input is blank so stored keys survive", () => {
    const form = validForm();
    form.targets[0]!.authKind = "bearer";
    form.targets[0]!.secretConfigured = true;
    const { secrets } = buildSavePayload(form);
    expect(secrets).toEqual({});
  });

  it("supports envKey auth, model list overrides and prefix/rename mapping", () => {
    const form = validForm();
    form.targets[0]!.authKind = "bearer";
    form.targets[0]!.envKey = "LIFE_SETTLE_ONCALL_ARK_API_KEY";
    form.targets[0]!.modelsUrl = "https://ark.example/v1/models";
    form.targets[0]!.modelsText = "ep-one\nep-two";
    form.targets[0]!.modelPrefix = "team/";
    form.targets[0]!.renamesText = "ep-one=main\nep-two=mini";
    const { config, secrets } = buildSavePayload(form);
    expect(config.targets[0]).toMatchObject({
      auth: { type: "bearer", envKey: "LIFE_SETTLE_ONCALL_ARK_API_KEY" },
      modelsUrl: "https://ark.example/v1/models",
      models: ["ep-one", "ep-two"],
      modelMapping: { prefix: "team/", renames: { "ep-one": "main", "ep-two": "mini" } },
    });
    expect(secrets).toEqual({});
    expect(validateForm(form)).toEqual([]);
  });

  it("rejects duplicate prefixes and cross-target exposed model conflicts", () => {
    const form = validForm();
    const second = createEmptyTarget();
    second.id = "t2";
    second.name = "Ark";
    second.baseUrl = "https://ark.example/api/v3";
    second.authKind = "none";
    second.secretRef = "target-t2-key";
    form.targets.push(second);

    form.targets[0]!.modelsText = "shared-model";
    form.targets[1]!.modelsText = "shared-model";
    form.targets[0]!.modelPrefix = "ferry/";
    form.targets[1]!.modelPrefix = "ferry/";
    let issues = validateForm(form);
    expect(issues.some((issue) => issue.message.includes("相同的模型前缀"))).toBe(true);
    expect(issues.some((issue) => issue.message.includes("对外模型名重复"))).toBe(true);

    form.targets[1]!.modelPrefix = "ark/";
    expect(validateForm(form)).toEqual([]);
  });

  it("rejects invalid env keys, model list URLs and duplicate mapped names", () => {
    const form = validForm();
    form.targets[0]!.authKind = "bearer";
    form.targets[0]!.envKey = "not-valid-key";
    form.targets[0]!.modelsUrl = "ftp://bad";
    form.targets[0]!.renamesText = "ep-a=same\nep-b=same";
    const fields = validateForm(form).map((issue) => issue.field);
    expect(fields).toContain("target:t1");
    expect(fields.filter((field) => field === "target:t1").length).toBeGreaterThanOrEqual(3);
  });

  it("validates loopback host, port range, urls and references", () => {
    const form = validForm();
    expect(validateForm(form)).toEqual([]);
    form.host = "0.0.0.0";
    form.port = "80";
    form.targets[0]!.baseUrl = "not-a-url";
    form.routes[0]!.targetId = "missing";
    form.routes[0]!.match = "wildcard";
    form.routes[0]!.pattern = "abc";
    const fields = validateForm(form).map((i) => i.field);
    expect(fields).toContain("host");
    expect(fields).toContain("port");
    expect(fields).toContain("target:t1");
    expect(fields).toContain("route:r1");
  });

  it("requires a wildcard pattern to contain a star", () => {
    const form = validForm();
    form.routes[0]!.match = "wildcard";
    form.routes[0]!.pattern = "ep-*";
    expect(validateForm(form).some((i) => i.field === "route:r1")).toBe(false);
  });

  it("moves drafts within bounds", () => {
    expect(moveDraft([1, 2, 3], 0, -1)).toEqual([1, 2, 3]);
    expect(moveDraft([1, 2, 3], 0, 1)).toEqual([2, 1, 3]);
    expect(moveDraft([1, 2, 3], 2, 1)).toEqual([1, 2, 3]);
  });

  it("round-trips a sanitized status into editable drafts without secrets", () => {
    const status = {
      config: {
        version: 1,
        name: "agg",
        host: "127.0.0.1",
        port: 8791,
        autostart: true,
        defaultTargetId: "t1",
        maxBodyBytes: 1024,
        targets: [
          {
            id: "t1",
            name: "Ark",
            baseUrl: "https://ark.example/api/v3",
            auth: { type: "bearer", secretRef: "ref" },
          },
        ],
        routes: [
          {
            id: "r1",
            name: "",
            match: "exact",
            pattern: "m",
            priority: 1,
            targetId: "t1",
            enabled: true,
          },
        ],
      },
      targets: [
        {
          id: "t1",
          name: "Ark",
          baseUrl: "https://ark.example/api/v3",
          auth: { type: "bearer", secretRef: "ref" },
          secretConfigured: true,
        },
      ],
    } as unknown as ModelAggregatorStatus;
    const form = formFromStatus(status);
    expect(form.targets[0]!.secretConfigured).toBe(true);
    expect(form.targets[0]!.secretInput).toBe("");
    expect(form.routes[0]!.priority).toBe("1");
  });

  it("builds per-model quotas, route fallback TPM and shared coordinator config", () => {
    const form = validForm();
    form.quotaEnabled = true;
    form.quotaConcurrencyEnabled = true;
    form.targets[0]!.modelQuotasText = "ep-one=120000\nep-two=80000";
    form.targets[0]!.modelConcurrencyText = "ep-one=4\nep-two=2";
    form.routes[0]!.quotaTpm = "50000";
    form.routes[0]!.quotaMaxConcurrency = "3";
    form.quotaCoordinatorMode = "client";
    form.quotaCoordinatorUrl = "http://10.0.0.2:8792";
    form.quotaCoordinatorSecretInput = "shared-secret";
    form.quotaCoordinatorFallbackLocal = false;
    const { config, secrets } = buildSavePayload(form);
    expect(config.targets[0]!.modelQuotas).toEqual({ "ep-one": 120000, "ep-two": 80000 });
    expect(config.targets[0]!.modelConcurrency).toEqual({ "ep-one": 4, "ep-two": 2 });
    expect(config.routes[0]!.quotaTpm).toBe(50000);
    expect(config.routes[0]!.quotaMaxConcurrency).toBe(3);
    expect(config.routes[0]!.quotaGroupId).toBeUndefined();
    expect(config.quota).toMatchObject({
      enabled: true,
      concurrencyEnabled: true,
      maxWaitMs: 86_400_000,
      safetyRatio: 0.85,
      outputReserveTokens: 4096,
      groups: [],
      coordinatorUrl: "http://10.0.0.2:8792",
      coordinatorSecretRef: "quota-coordinator",
      coordinatorFallbackLocal: false,
    });
    expect(secrets).toEqual({ "quota-coordinator": "shared-secret" });
    expect(validateForm(form)).toEqual([]);
  });

  it("validates model quotas, route fallback TPM and quota settings", () => {
    const form = validForm();
    form.quotaEnabled = true;
    form.quotaConcurrencyEnabled = true;
    form.targets[0]!.modelQuotasText = "ep-one=0\nbad-line";
    form.targets[0]!.modelConcurrencyText = "ep-one=0\nbad-line";
    form.routes[0]!.quotaTpm = "0";
    form.routes[0]!.quotaMaxConcurrency = "0";
    form.quotaMaxWaitMs = "604800001";
    form.quotaSafetyRatio = "1.5";
    form.quotaOutputReserveTokens = "-1";
    let fields = validateForm(form).map((issue) => issue.field);
    expect(fields).toContain("target:t1");
    expect(fields).toContain("quotaMaxWaitMs");
    expect(fields).toContain("quotaSafetyRatio");
    expect(fields).toContain("quotaOutputReserveTokens");
    expect(fields).toContain("route:r1");

    const client = validForm();
    client.quotaCoordinatorMode = "client";
    client.quotaCoordinatorUrl = "ftp://bad";
    fields = validateForm(client).map((issue) => issue.field);
    expect(fields).toContain("quotaCoordinatorUrl");
    expect(fields).toContain("quotaCoordinatorSecret");

    const host = validForm();
    host.quotaCoordinatorMode = "host";
    host.quotaCoordinatorServePort = host.port;
    host.quotaCoordinatorSecretConfigured = true;
    fields = validateForm(host).map((issue) => issue.field);
    expect(fields).toContain("quotaCoordinatorServePort");
  });

  it("round-trips model quotas and migrates legacy quota groups", () => {
    const form = validForm();
    form.quotaEnabled = true;
    form.quotaConcurrencyEnabled = true;
    form.targets[0]!.modelQuotasText = "ep-one=1000";
    form.targets[0]!.modelConcurrencyText = "ep-one=2";
    form.routes[0]!.quotaTpm = "500";
    form.routes[0]!.quotaMaxConcurrency = "5";
    form.quotaCoordinatorMode = "host";
    form.quotaCoordinatorServePort = "8792";
    form.quotaCoordinatorSecretConfigured = true;
    const payload = buildSavePayload(form);
    const roundTripped = formFromStatus({
      config: payload.config,
      targets: [],
      quotaSecretConfigured: true,
    } as unknown as ModelAggregatorStatus);
    expect(roundTripped.quotaEnabled).toBe(true);
    expect(roundTripped.quotaConcurrencyEnabled).toBe(true);
    expect(roundTripped.targets[0]!.modelQuotasText).toBe("ep-one=1000");
    expect(roundTripped.targets[0]!.modelConcurrencyText).toBe("ep-one=2");
    expect(roundTripped.routes[0]!.quotaTpm).toBe("500");
    expect(roundTripped.routes[0]!.quotaMaxConcurrency).toBe("5");
    expect(roundTripped.quotaCoordinatorMode).toBe("host");
    expect(roundTripped.quotaCoordinatorServePort).toBe("8792");
    expect(roundTripped.quotaCoordinatorSecretConfigured).toBe(true);
    expect(roundTripped.quotaCoordinatorSecretInput).toBe("");

    const legacy = buildSavePayload(form).config;
    legacy.quota = {
      ...legacy.quota!,
      groups: [{ id: "g1", name: "旧组", tpm: 120000 }],
    };
    legacy.routes[0] = {
      ...legacy.routes[0]!,
      match: "exact",
      pattern: "team/ep-one",
      quotaGroupId: "g1",
      quotaTpm: undefined,
    };
    legacy.targets[0] = {
      ...legacy.targets[0]!,
      modelMapping: { prefix: "team/" },
      modelQuotas: undefined,
    };
    const migrated = formFromStatus({
      config: legacy,
      targets: [],
      quotaSecretConfigured: true,
    } as unknown as ModelAggregatorStatus);
    expect(migrated.targets[0]!.modelQuotasText).toBe("ep-one=120000");
    expect(migrated.routes[0]!.quotaTpm).toBe("120000");
  });
});
