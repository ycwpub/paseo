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

  it("builds quota groups, route binding and shared coordinator config", () => {
    const form = validForm();
    form.quotaEnabled = true;
    form.quotaGroups = [{ id: "ark-main", name: "方舟主接入点", tpm: "120000" }];
    form.routes[0]!.quotaGroupId = "ark-main";
    form.quotaCoordinatorMode = "client";
    form.quotaCoordinatorUrl = "http://10.0.0.2:8792";
    form.quotaCoordinatorSecretInput = "shared-secret";
    form.quotaCoordinatorFallbackLocal = false;
    const { config, secrets } = buildSavePayload(form);
    expect(config.quota).toMatchObject({
      enabled: true,
      maxWaitMs: 86_400_000,
      safetyRatio: 0.85,
      outputReserveTokens: 4096,
      groups: [{ id: "ark-main", name: "方舟主接入点", tpm: 120000 }],
      coordinatorUrl: "http://10.0.0.2:8792",
      coordinatorSecretRef: "quota-coordinator",
      coordinatorFallbackLocal: false,
    });
    expect(config.routes[0]!.quotaGroupId).toBe("ark-main");
    expect(secrets).toEqual({ "quota-coordinator": "shared-secret" });
  });

  it("validates quota settings and route group references", () => {
    const form = validForm();
    form.quotaEnabled = true;
    form.quotaGroups = [
      { id: "g1", name: "组1", tpm: "1000" },
      { id: "g1", name: "组2", tpm: "0" },
    ];
    form.routes[0]!.quotaGroupId = "missing";
    form.quotaMaxWaitMs = "604800001";
    form.quotaSafetyRatio = "1.5";
    form.quotaOutputReserveTokens = "-1";
    let fields = validateForm(form).map((issue) => issue.field);
    expect(fields).toContain("quota-group:g1");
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

  it("round-trips quota config and never pulls the stored secret into the form", () => {
    const form = validForm();
    form.quotaEnabled = true;
    form.quotaGroups = [{ id: "g1", name: "组1", tpm: "1000" }];
    form.routes[0]!.quotaGroupId = "g1";
    form.quotaCoordinatorMode = "host";
    form.quotaCoordinatorServePort = "8792";
    form.quotaCoordinatorSecretConfigured = true;
    const payload = buildSavePayload(form);
    const status = {
      config: payload.config,
      targets: [],
      quotaSecretConfigured: true,
    } as unknown as ModelAggregatorStatus;
    const roundTripped = formFromStatus(status);
    expect(roundTripped.quotaEnabled).toBe(true);
    expect(roundTripped.quotaGroups).toMatchObject([{ id: "g1", name: "组1", tpm: "1000" }]);
    expect(roundTripped.routes[0]!.quotaGroupId).toBe("g1");
    expect(roundTripped.quotaCoordinatorMode).toBe("host");
    expect(roundTripped.quotaCoordinatorServePort).toBe("8792");
    expect(roundTripped.quotaCoordinatorSecretConfigured).toBe(true);
    expect(roundTripped.quotaCoordinatorSecretInput).toBe("");
  });
});
