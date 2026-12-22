import { describe, expect, it } from "vitest";
import {
  buildSavePayload,
  createDefaultFormState,
  createEmptyModel,
  createEmptyRoute,
  createEmptyTarget,
  formFromStatus,
  moveDraft,
  parseModelConcurrency,
  parseModelQuotas,
  parseModelRenames,
  validateForm,
  type AggregatorTargetModelDraft,
} from "./model-aggregator-form";
import type { ModelAggregatorStatus } from "@getpaseo/protocol/model-aggregator";

function modelDraft(
  endpoint: string,
  patch: Partial<AggregatorTargetModelDraft> = {},
): AggregatorTargetModelDraft {
  return {
    ...createEmptyModel(),
    endpoint,
    ...patch,
  };
}

function validForm() {
  const form = createDefaultFormState();
  const target = createEmptyTarget("ferry", "t1");
  target.name = "Ferry";
  target.baseUrl = "http://127.0.0.1:8790/v1";
  target.authKind = "none";
  target.secretRef = "target-t1-key";
  form.targets = [target];
  form.defaultTargetId = "t1";
  return form;
}

describe("aggregator form model", () => {
  it("builds a valid config with target-level match conditions and no standalone routes", () => {
    const form = validForm();
    form.targets[0]!.authKind = "bearer";
    form.targets[0]!.secretInput = "sk-secret";
    const { config, secrets } = buildSavePayload(form);
    expect(config.port).toBe(8791);
    expect(config.targets[0]!.sourceType).toBe("ferry");
    expect(config.targets[0]!.auth).toEqual({ type: "bearer", secretRef: "target-t1-key" });
    expect(config.targets[0]!.match).toMatchObject({
      enabled: true,
      match: "prefix",
      pattern: "ferry-",
    });
    expect(config.routes).toEqual([]);
    expect(secrets).toEqual({ "target-t1-key": "sk-secret" });
  });

  it("omits secrets when the input is blank so stored keys survive", () => {
    const form = validForm();
    form.targets[0]!.authKind = "bearer";
    form.targets[0]!.secretConfigured = true;
    const { secrets } = buildSavePayload(form);
    expect(secrets).toEqual({});
  });

  it("supports envKey auth, model mapping, structured models and per-model limits", () => {
    const form = validForm();
    const target = form.targets[0]!;
    target.authKind = "bearer";
    target.envKey = "LIFE_SETTLE_ONCALL_ARK_API_KEY";
    target.modelsUrl = "https://ferry.example/v1/models";
    target.modelPrefix = "ferry-";
    target.renamesText = "ep-one=main\nep-two=mini";
    target.models = [
      modelDraft("ep-one", {
        modelName: "deepseek-v4-1-flash-261214",
        displayName: "DeepSeek V4.1 Flash",
        contextWindow: "200000",
        tokensPerMinute: "120000",
        maxConcurrency: "4",
        reasoningEfforts: "low, medium, high",
        priority: "120",
      }),
      modelDraft("ep-two"),
    ];
    const { config, secrets } = buildSavePayload(form);
    expect(config.targets[0]).toMatchObject({
      sourceType: "ferry",
      auth: { type: "bearer", envKey: "LIFE_SETTLE_ONCALL_ARK_API_KEY" },
      modelsUrl: "https://ferry.example/v1/models",
      modelMapping: { prefix: "ferry-", renames: { "ep-one": "main", "ep-two": "mini" } },
      modelQuotas: { "ep-one": 120000 },
      modelConcurrency: { "ep-one": 4 },
      match: { enabled: true, match: "prefix", pattern: "ferry-" },
    });
    expect(config.targets[0]!.models).toEqual([
      {
        endpoint: "ep-one",
        modelName: "deepseek-v4-1-flash-261214",
        displayName: "DeepSeek V4.1 Flash",
        contextWindow: 200000,
        tokensPerMinute: 120000,
        maxConcurrency: 4,
        reasoningEfforts: ["low", "medium", "high"],
        priority: 120,
      },
      { endpoint: "ep-two" },
    ]);
    expect(secrets).toEqual({});
    expect(validateForm(form)).toEqual([]);
  });

  it("normalizes ark Base URL without /v3 and supports manual ark models", () => {
    const form = validForm();
    const ark = createEmptyTarget("ark", "ark");
    ark.name = "方舟";
    ark.baseUrl = "https://ark.example/api/v3";
    ark.authKind = "bearer";
    ark.envKey = "ARK_API_KEY";
    ark.models = [
      modelDraft("ep-20261214193227-fjkqw", {
        modelName: "deepseek-v4-1-flash-261214",
        displayName: "DeepSeek V4.1 Flash",
        contextWindow: "200000",
        reasoningEfforts: "low, high",
      }),
    ];
    form.targets.push(ark);
    expect(validateForm(form).some((issue) => issue.message.includes("不要包含 /v3"))).toBe(true);

    const { config } = buildSavePayload(form);
    const savedArk = config.targets.find((target) => target.id === "ark")!;
    expect(savedArk.sourceType).toBe("ark");
    expect(savedArk.baseUrl).toBe("https://ark.example/api");
    expect(savedArk.wireApi).toBe("responses");
    expect(savedArk.wireApis).toEqual(["responses", "chat_completions", "messages"]);
    expect(savedArk.modelMapping).toEqual({ prefix: "ark-" });
    expect(savedArk.match).toMatchObject({ match: "prefix", pattern: "ark-" });
    expect(savedArk.models).toEqual([
      {
        endpoint: "ep-20261214193227-fjkqw",
        modelName: "deepseek-v4-1-flash-261214",
        displayName: "DeepSeek V4.1 Flash",
        contextWindow: 200000,
        reasoningEfforts: ["low", "high"],
      },
    ]);
  });

  it("defaults new ferry, ark and custom targets to all three wire APIs", () => {
    const ferry = createEmptyTarget("ferry", "f1");
    const ark = createEmptyTarget("ark", "a1");
    const custom = createEmptyTarget("custom", "c1");
    expect(ferry.wireApis).toEqual(["responses", "chat_completions", "messages"]);
    expect(ark.wireApis).toEqual(["responses", "chat_completions", "messages"]);
    expect(custom.wireApis).toEqual(["responses", "chat_completions", "messages"]);
    expect(custom.baseUrl).toBe("");
    expect(custom.modelPrefix).toBe("");
    expect(custom.matchPattern).toBe("custom-");
    expect(custom.matchPriority).toBe("100");
    const form = validForm();
    const { config } = buildSavePayload(form);
    expect(config.targets[0]!.wireApi).toBe("responses");
    expect(config.targets[0]!.wireApis).toEqual(["responses", "chat_completions", "messages"]);
  });

  it("saves custom third-party targets with model list URLs and their own prefix", () => {
    const form = validForm();
    const custom = createEmptyTarget("custom", "custom");
    custom.name = "自定义网关";
    custom.baseUrl = "https://thirdparty.example/v1/";
    custom.authKind = "bearer";
    custom.envKey = "THIRD_PARTY_API_KEY";
    custom.modelsUrl = "https://thirdparty.example/v1/models";
    custom.modelPrefix = "tp-";
    custom.matchPattern = "tp-";
    custom.models = [modelDraft("gpt-5", { displayName: "GPT-5" })];
    form.targets.push(custom);
    expect(validateForm(form)).toEqual([]);
    const { config } = buildSavePayload(form);
    const saved = config.targets.find((target) => target.id === "custom")!;
    expect(saved).toMatchObject({
      sourceType: "custom",
      baseUrl: "https://thirdparty.example/v1",
      wireApi: "responses",
      auth: { type: "bearer", envKey: "THIRD_PARTY_API_KEY" },
      modelsUrl: "https://thirdparty.example/v1/models",
      modelMapping: { prefix: "tp-" },
      match: { enabled: true, match: "prefix", pattern: "tp-" },
    });
    expect(saved.models).toEqual([{ endpoint: "gpt-5", displayName: "GPT-5" }]);

    const roundTripped = formFromStatus({
      config,
      targets: [],
    } as unknown as ModelAggregatorStatus);
    const target = roundTripped.targets.find((item) => item.id === "custom")!;
    expect(target.sourceType).toBe("custom");
    expect(target.modelsUrl).toBe("https://thirdparty.example/v1/models");
    expect(target.modelPrefix).toBe("tp-");
  });

  it("rejects custom targets without a base URL or with duplicate model IDs", () => {
    const form = validForm();
    const custom = createEmptyTarget("custom", "custom");
    custom.name = "自定义网关";
    custom.models = [modelDraft("gpt-5"), modelDraft("gpt-5")];
    form.targets.push(custom);
    const issues = validateForm(form);
    expect(issues.some((issue) => issue.message.includes("Base URL 非法"))).toBe(true);
    expect(issues.some((issue) => issue.message.includes("模型 ID 重复"))).toBe(true);
  });

  it("rejects modelsUrl on ark targets", () => {
    const form = validForm();
    const ark = createEmptyTarget("ark", "ark");
    ark.name = "方舟";
    ark.modelsUrl = "https://ark.example/api/models";
    form.targets.push(ark);
    expect(validateForm(form).some((issue) => issue.message.includes("不支持模型列表地址"))).toBe(
      true,
    );
  });

  it("rejects duplicate prefixes and cross-target exposed model conflicts", () => {
    const form = validForm();
    const second = createEmptyTarget("ark", "t2");
    second.name = "Ark";
    second.baseUrl = "https://ark.example/api";
    second.authKind = "none";
    second.secretRef = "target-t2-key";
    form.targets.push(second);

    form.targets[0]!.models = [modelDraft("shared-model")];
    form.targets[1]!.models = [modelDraft("shared-model")];
    form.targets[0]!.modelPrefix = "ferry/";
    form.targets[1]!.modelPrefix = "ferry/";
    const issues = validateForm(form);
    expect(issues.some((issue) => issue.message.includes("相同的模型前缀"))).toBe(true);
    expect(issues.some((issue) => issue.message.includes("对外模型名重复"))).toBe(true);

    form.targets[1]!.modelPrefix = "ark/";
    // Match conditions still overlap only if patterns match; make them distinct.
    form.targets[1]!.matchPattern = "ark/";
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

  it("allows non-loopback hosts and validates host format, port range, urls, target matches and references", () => {
    const form = validForm();
    expect(validateForm(form)).toEqual([]);
    form.host = "0.0.0.0";
    expect(validateForm(form)).toEqual([]);
    form.host = "bad host";
    form.port = "80";
    form.targets[0]!.baseUrl = "not-a-url";
    form.routes.push({ ...createEmptyRoute("missing"), match: "wildcard", pattern: "abc" });
    const fields = validateForm(form).map((i) => i.field);
    expect(fields).toContain("host");
    expect(fields).toContain("port");
    expect(fields).toContain("target:t1");
    expect(fields.some((field) => field.startsWith("route:"))).toBe(true);
  });

  it("requires wildcard target match patterns to contain a star", () => {
    const form = validForm();
    form.targets[0]!.matchType = "wildcard";
    form.targets[0]!.matchPattern = "ep-*";
    expect(validateForm(form).some((i) => i.field === "target:t1")).toBe(false);
    form.targets[0]!.matchPattern = "ep-";
    expect(validateForm(form).some((i) => i.field === "target:t1")).toBe(true);
  });

  it("validates structured model numeric fields", () => {
    const form = validForm();
    form.targets[0]!.models = [
      modelDraft("ep-one", {
        contextWindow: "0",
        tokensPerMinute: "0",
        maxConcurrency: "999999",
      }),
    ];
    const issues = validateForm(form);
    expect(issues.some((issue) => issue.message.includes("上下文窗口"))).toBe(true);
    expect(issues.some((issue) => issue.message.includes("每分钟 token 数"))).toBe(true);
    expect(issues.some((issue) => issue.message.includes("任务并发度"))).toBe(true);
  });

  it("omits default model priority and validates priority bounds", () => {
    const form = validForm();
    form.targets[0]!.models = [
      modelDraft("ep-default"),
      modelDraft("ep-priority", { priority: "-20" }),
    ];
    const { config } = buildSavePayload(form);
    expect(config.targets[0]!.models).toEqual([
      { endpoint: "ep-default" },
      { endpoint: "ep-priority", priority: -20 },
    ]);
    expect(validateForm(form)).toEqual([]);

    form.targets[0]!.models = [
      modelDraft("ep-text", { priority: "abc" }),
      modelDraft("ep-large", { priority: "100001" }),
    ];
    const priorityIssues = validateForm(form).filter((issue) => issue.message.includes("优先级"));
    expect(priorityIssues).toHaveLength(2);
  });

  it("keeps an explicit model priority of 100 distinct from the empty inherit value", () => {
    const form = validForm();
    form.targets[0]!.models = [
      modelDraft("ep-inherit"),
      modelDraft("ep-explicit", { priority: "100" }),
    ];
    const { config } = buildSavePayload(form);
    expect(config.targets[0]!.models).toEqual([
      { endpoint: "ep-inherit" },
      { endpoint: "ep-explicit", priority: 100 },
    ]);
    const roundTripped = formFromStatus({
      config,
      targets: [],
    } as unknown as ModelAggregatorStatus);
    expect(roundTripped.targets[0]!.models.map((model) => model.priority)).toEqual(["", "100"]);
  });

  it("moves drafts within bounds", () => {
    expect(moveDraft([1, 2, 3], 0, -1)).toEqual([1, 2, 3]);
    expect(moveDraft([1, 2, 3], 0, 1)).toEqual([2, 1, 3]);
    expect(moveDraft([1, 2, 3], 2, 1)).toEqual([1, 2, 3]);
  });

  it("saves a downstream wire API array, requires at least one protocol and migrates legacy targets", () => {
    const form = validForm();
    form.targets[0]!.wireApis = ["chat_completions", "messages"];
    const { config } = buildSavePayload(form);
    expect(config.targets[0]!.wireApi).toBe("chat_completions");
    expect(config.targets[0]!.wireApis).toEqual(["chat_completions", "messages"]);

    const emptyForm = validForm();
    emptyForm.targets[0]!.wireApis = [];
    expect(validateForm(emptyForm).some((issue) => issue.message.includes("至少选择一个"))).toBe(
      true,
    );

    const legacy = {
      config: {
        version: 1,
        name: "agg",
        host: "127.0.0.1",
        port: 8791,
        autostart: true,
        maxBodyBytes: 1024,
        targets: [
          {
            id: "legacy",
            name: "Legacy",
            baseUrl: "https://ark.example/api",
            auth: { type: "none" },
          },
          {
            id: "legacy-single",
            name: "Legacy Single",
            baseUrl: "https://ark.example/api",
            wireApi: "messages",
            auth: { type: "none" },
          },
        ],
        routes: [],
      },
      targets: [],
    } as unknown as ModelAggregatorStatus;
    const legacyForm = formFromStatus(legacy);
    expect(legacyForm.targets[0]!.wireApis).toEqual(["responses"]);
    expect(legacyForm.targets[1]!.wireApis).toEqual(["messages"]);
  });

  it("round-trips a sanitized status, migrates legacy routes into target matches and normalizes ark base", () => {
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
            models: ["ep-one", { endpoint: "ep-two", displayName: "Two", contextWindow: 32000 }],
            modelQuotas: { "ep-one": 120000, "ep-three": 5000 },
            modelConcurrency: { "ep-one": 4 },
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
    const target = form.targets[0]!;
    expect(target.secretConfigured).toBe(true);
    expect(target.secretInput).toBe("");
    expect(target.sourceType).toBe("ark");
    expect(target.baseUrl).toBe("https://ark.example/api");
    expect(target.wireApis).toEqual(["responses"]);
    expect(target.matchType).toBe("exact");
    expect(target.matchPattern).toBe("m");
    expect(target.matchPriority).toBe("1");
    expect(target.models).toEqual([
      modelDraft("ep-one", { tokensPerMinute: "120000", maxConcurrency: "4" }),
      modelDraft("ep-two", { displayName: "Two", contextWindow: "32000" }),
      modelDraft("ep-three", { tokensPerMinute: "5000" }),
    ]);
    expect(form.routes).toEqual([]);
  });

  it("builds per-model quotas, target fallback limits and shared coordinator config", () => {
    const form = validForm();
    form.quotaEnabled = true;
    form.quotaConcurrencyEnabled = true;
    form.targets[0]!.models = [
      modelDraft("ep-one", { tokensPerMinute: "120000", maxConcurrency: "4" }),
      modelDraft("ep-two", { tokensPerMinute: "80000", maxConcurrency: "2" }),
    ];
    form.targets[0]!.quotaTpm = "50000";
    form.targets[0]!.quotaMaxConcurrency = "3";
    form.quotaCoordinatorMode = "client";
    form.quotaCoordinatorUrl = "http://10.0.0.2:8792";
    form.quotaCoordinatorSecretInput = "shared-secret";
    form.quotaCoordinatorFallbackLocal = false;
    const { config, secrets } = buildSavePayload(form);
    expect(config.targets[0]!.modelQuotas).toEqual({ "ep-one": 120000, "ep-two": 80000 });
    expect(config.targets[0]!.modelConcurrency).toEqual({ "ep-one": 4, "ep-two": 2 });
    expect(config.targets[0]!.match).toMatchObject({
      quotaTpm: 50000,
      quotaMaxConcurrency: 3,
    });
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

  it("validates model quotas, target fallback limits and quota settings", () => {
    const form = validForm();
    form.quotaEnabled = true;
    form.quotaConcurrencyEnabled = true;
    form.targets[0]!.models = [modelDraft("ep-one", { tokensPerMinute: "0", maxConcurrency: "0" })];
    form.targets[0]!.quotaTpm = "0";
    form.targets[0]!.quotaMaxConcurrency = "0";
    form.quotaMaxWaitMs = "604800001";
    form.quotaSafetyRatio = "1.5";
    form.quotaOutputReserveTokens = "-1";
    const fields = validateForm(form).map((issue) => issue.field);
    expect(fields).toContain("target:t1");
    expect(fields).toContain("quotaMaxWaitMs");
    expect(fields).toContain("quotaSafetyRatio");
    expect(fields).toContain("quotaOutputReserveTokens");

    const client = validForm();
    client.quotaCoordinatorMode = "client";
    client.quotaCoordinatorUrl = "ftp://bad";
    const clientFields = validateForm(client).map((issue) => issue.field);
    expect(clientFields).toContain("quotaCoordinatorUrl");
    expect(clientFields).toContain("quotaCoordinatorSecret");

    const host = validForm();
    host.quotaCoordinatorMode = "host";
    host.quotaCoordinatorServePort = host.port;
    host.quotaCoordinatorSecretConfigured = true;
    expect(validateForm(host).map((issue) => issue.field)).toContain("quotaCoordinatorServePort");
  });

  it("round-trips model limits, target match quotas and coordinator settings", () => {
    const form = validForm();
    form.quotaEnabled = true;
    form.quotaConcurrencyEnabled = true;
    form.targets[0]!.models = [
      modelDraft("ep-one", { tokensPerMinute: "1000", maxConcurrency: "2" }),
    ];
    form.targets[0]!.quotaTpm = "500";
    form.targets[0]!.quotaMaxConcurrency = "5";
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
    const target = roundTripped.targets[0]!;
    expect(target.models[0]).toMatchObject({ tokensPerMinute: "1000", maxConcurrency: "2" });
    expect(target.quotaTpm).toBe("500");
    expect(target.quotaMaxConcurrency).toBe("5");
    expect(roundTripped.quotaCoordinatorMode).toBe("host");
    expect(roundTripped.quotaCoordinatorServePort).toBe("8792");
    expect(roundTripped.quotaCoordinatorSecretConfigured).toBe(true);
    expect(roundTripped.quotaCoordinatorSecretInput).toBe("");
  });

  it("builds, validates and round-trips per-model dynamic concurrency tiers", () => {
    const form = validForm();
    form.quotaEnabled = true;
    form.quotaConcurrencyEnabled = true;
    const target = form.targets[0]!;
    const dynamicTiers = [
      { usageRatePercent: "10", concurrency: "5" },
      { usageRatePercent: "25", concurrency: "2" },
      { usageRatePercent: "100", concurrency: "1" },
    ];
    target.models = [
      modelDraft("ep-dyn", {
        tokensPerMinute: "1000",
        maxConcurrency: "3",
        dynamicConcurrencyEnabled: true,
        dynamicUpdateIntervalMinutes: "30",
        dynamicWindowMinutes: "120",
        dynamicPercentile: "95",
        dynamicTiers,
      }),
      modelDraft("ep-static", { maxConcurrency: "2" }),
    ];
    expect(validateForm(form)).toEqual([]);
    const { config } = buildSavePayload(form);
    expect(config.quota).not.toHaveProperty("dynamicConcurrency");
    expect(config.targets[0]!.models).toEqual([
      {
        endpoint: "ep-dyn",
        tokensPerMinute: 1000,
        maxConcurrency: 3,
        dynamicConcurrency: {
          enabled: true,
          updateIntervalMs: 1_800_000,
          windowMs: 7_200_000,
          percentile: 95,
          tiers: [
            { usageRatePercent: 10, concurrency: 5 },
            { usageRatePercent: 25, concurrency: 2 },
            { usageRatePercent: 100, concurrency: 1 },
          ],
        },
      },
      { endpoint: "ep-static", maxConcurrency: 2 },
    ]);
    const roundTripped = formFromStatus({
      config,
      targets: [],
      quotaSecretConfigured: false,
    } as unknown as ModelAggregatorStatus);
    const models = roundTripped.targets[0]!.models;
    expect(models[0]).toMatchObject({
      dynamicConcurrencyEnabled: true,
      dynamicUpdateIntervalMinutes: "30",
      dynamicWindowMinutes: "120",
      dynamicPercentile: "95",
      dynamicTiers,
    });
    expect(models[1]!.dynamicConcurrencyEnabled).toBe(false);

    const withoutConcurrency = validForm();
    withoutConcurrency.targets[0]!.models = [
      modelDraft("ep-dyn", { dynamicConcurrencyEnabled: true }),
    ];
    expect(
      validateForm(withoutConcurrency).some((issue) =>
        issue.message.includes("需先启用任务并发度"),
      ),
    ).toBe(true);

    const badTiers = validForm();
    badTiers.quotaConcurrencyEnabled = true;
    badTiers.targets[0]!.models = [
      modelDraft("ep-dyn", {
        dynamicConcurrencyEnabled: true,
        dynamicTiers: [
          { usageRatePercent: "20", concurrency: "2" },
          { usageRatePercent: "10", concurrency: "3" },
        ],
      }),
    ];
    const tierMessages = validateForm(badTiers)
      .filter((issue) => issue.field.endsWith(":dynamicConcurrency"))
      .map((issue) => issue.message)
      .join(";");
    expect(tierMessages).toMatch(/严格递增/);
    expect(tierMessages).toMatch(/并发令牌不增/);

    const badScalars = validForm();
    badScalars.quotaConcurrencyEnabled = true;
    badScalars.targets[0]!.models = [
      modelDraft("ep-dyn", {
        dynamicConcurrencyEnabled: true,
        dynamicUpdateIntervalMinutes: "0",
        dynamicWindowMinutes: "99999",
        dynamicPercentile: "101",
      }),
    ];
    const scalarMessages = validateForm(badScalars)
      .filter((issue) => issue.field.endsWith(":dynamicConcurrency"))
      .map((issue) => issue.message)
      .join(";");
    expect(scalarMessages).toMatch(/更新间隔/);
    expect(scalarMessages).toMatch(/统计窗口/);
    expect(scalarMessages).toMatch(/分位/);
  });

  it("parses legacy multiline helpers", () => {
    expect(parseModelRenames("a=b\nc=d")).toEqual({ renames: { a: "b", c: "d" }, errors: [] });
    expect(parseModelQuotas("ep=1000")).toEqual({ quotas: { ep: 1000 }, errors: [] });
    expect(parseModelConcurrency("ep=4")).toEqual({ limits: { ep: 4 }, errors: [] });
  });

  it("moves legacy Ferry display names into model names on load", () => {
    const form = validForm();
    form.targets[0]!.models = [
      modelDraft("ferry-alpha", { displayName: "Ferry Alpha" }),
      modelDraft("ferry-beta", { modelName: "Ferry Beta Model", displayName: "Ferry Beta" }),
    ];
    const ark = createEmptyTarget("ark", "ark");
    ark.name = "方舟";
    ark.models = [modelDraft("ep-one", { displayName: "Ark Display" })];
    form.targets.push(ark);
    const { config } = buildSavePayload(form);
    const loaded = formFromStatus({
      config,
      targets: [],
    } as unknown as ModelAggregatorStatus);
    const ferry = loaded.targets.find((target) => target.id === "t1")!;
    expect(ferry.models[0]).toMatchObject({ modelName: "Ferry Alpha", displayName: "" });
    expect(ferry.models[1]).toMatchObject({
      modelName: "Ferry Beta Model",
      displayName: "Ferry Beta",
    });
    const loadedArk = loaded.targets.find((target) => target.id === "ark")!;
    expect(loadedArk.models[0]).toMatchObject({ modelName: "", displayName: "Ark Display" });
  });
});
