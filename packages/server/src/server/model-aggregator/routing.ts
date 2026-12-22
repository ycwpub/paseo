import {
  AggregatorConfigSchema,
  MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_PERCENTILE,
  MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_TIERS,
  MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_UPDATE_INTERVAL_MS,
  MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_WINDOW_MS,
  type AggregatorConfig,
  type AggregatorQuotaGroup,
  type AggregatorRoute,
  type AggregatorRouteTest,
  type AggregatorTarget,
  type AggregatorTargetMatch,
  type AggregatorTargetModel,
} from "@getpaseo/protocol/model-aggregator";
import {
  AGGREGATOR_WIRE_APIS,
  hasLegacyArkWireVersionPath,
  normalizeAggregatorBaseUrl,
  normalizeAggregatorWireApis,
  resolveAggregatorTargetUrl,
  type AggregatorWireApi,
} from "@getpaseo/protocol/model-aggregator-endpoint";

/** First release binds loopback only; these are the accepted listen hosts. */
export const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export class AggregatorConfigError extends Error {
  constructor(
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = "AggregatorConfigError";
  }
}

/** Parse + semantic validation. Returns a normalized config or throws with a Chinese, actionable message. */
function normalizeModelDynamicConcurrency(
  dynamic: AggregatorTargetModel["dynamicConcurrency"],
): AggregatorTargetModel["dynamicConcurrency"] {
  if (!dynamic) return undefined;
  return {
    enabled: dynamic.enabled ?? false,
    updateIntervalMs:
      dynamic.updateIntervalMs ?? MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_UPDATE_INTERVAL_MS,
    windowMs: dynamic.windowMs ?? MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_WINDOW_MS,
    percentile: dynamic.percentile ?? MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_PERCENTILE,
    tiers: dynamic.tiers?.length
      ? dynamic.tiers
      : MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_TIERS.map((tier) => ({
          usageRatePercent: tier.usageRatePercent,
          concurrency: tier.concurrency,
        })),
  };
}

function normalizeTargetDynamicConcurrency(target: AggregatorTarget): AggregatorTarget {
  if (!target.models?.length) return target;
  return {
    ...target,
    models: target.models.map((entry) => {
      if (typeof entry === "string" || !entry.dynamicConcurrency) return entry;
      return Object.assign({}, entry, {
        dynamicConcurrency: normalizeModelDynamicConcurrency(entry.dynamicConcurrency),
      });
    }),
  };
}

export function validateAggregatorConfig(input: unknown): AggregatorConfig {
  const parsed = AggregatorConfigSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path?.join(".") ?? "config";
    throw new AggregatorConfigError(
      `聚合配置无效（${path}）：${issue?.message ?? "格式错误"}`,
      path,
    );
  }
  const config: AggregatorConfig = {
    ...parsed.data,
    targets: parsed.data.targets.map(normalizeTargetDynamicConcurrency),
  };

  if (!/^[A-Za-z0-9.\-:[\]]+$/u.test(config.host)) {
    throw new AggregatorConfigError("聚合代理监听地址格式无效。", "host");
  }
  if (config.mode === "remote" && !config.remote?.url) {
    throw new AggregatorConfigError("接入远端模型聚合代理时必须填写远端地址。", "remote");
  }

  const targetIds = new Set<string>();
  for (const target of config.targets) {
    if (targetIds.has(target.id))
      throw new AggregatorConfigError(`转发目标 ID 重复：${target.id}`, "targets");
    targetIds.add(target.id);
    assertSafeBaseUrl(target, config);
    validateTargetAuth(target);
    validateTargetModels(target);
  }
  validateCrossTargetModels(config);

  if (config.defaultTargetId && !targetIds.has(config.defaultTargetId)) {
    throw new AggregatorConfigError("默认转发目标不存在，请重新选择。", "defaultTargetId");
  }

  const routeIds = new Set<string>();
  for (const route of config.routes) {
    if (routeIds.has(route.id))
      throw new AggregatorConfigError(`路由规则 ID 重复：${route.id}`, "routes");
    routeIds.add(route.id);
    if (!targetIds.has(route.targetId)) {
      throw new AggregatorConfigError(
        `规则「${route.name}」引用的转发目标已删除，请重新选择。`,
        "routes",
      );
    }
    validatePattern(route);
  }

  validateQuota(config);

  return config;
}

function assertUniqueQuotaGroups(groups: AggregatorQuotaGroup[]): Set<string> {
  const groupIds = new Set<string>();
  for (const group of groups) {
    if (groupIds.has(group.id)) {
      throw new AggregatorConfigError(`额度组 ID 重复：${group.id}`, "quota");
    }
    groupIds.add(group.id);
  }
  return groupIds;
}

function assertCoordinatorUrl(rawUrl: string): void {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new AggregatorConfigError("共享额度协调端地址不是合法 URL。", "quota");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new AggregatorConfigError("共享额度协调端地址仅支持 http/https。", "quota");
  }
  if (url.username || url.password) {
    throw new AggregatorConfigError("共享额度协调端地址不能内嵌凭据。", "quota");
  }
}

function validateCoordinatorSettings(
  quota: NonNullable<AggregatorConfig["quota"]>,
  listenPort: number,
): void {
  if (quota.coordinatorUrl) assertCoordinatorUrl(quota.coordinatorUrl);
  if (
    quota.coordinatorServeHost !== undefined &&
    !/^[A-Za-z0-9.\-:[\]]+$/u.test(quota.coordinatorServeHost)
  ) {
    throw new AggregatorConfigError("共享额度协调端监听地址格式非法。", "quota");
  }
  if (quota.coordinatorServePort !== undefined && quota.coordinatorServePort === listenPort) {
    throw new AggregatorConfigError("共享额度协调端端口不能与聚合代理监听端口相同。", "quota");
  }
  const hasCoordinator = Boolean(quota.coordinatorUrl) || quota.coordinatorServePort !== undefined;
  if (hasCoordinator && !quota.coordinatorSecretRef) {
    throw new AggregatorConfigError("配置共享额度协调端时必须填写共享密钥引用。", "quota");
  }
  if (quota.coordinatorUrl && quota.coordinatorServePort !== undefined) {
    throw new AggregatorConfigError("共享额度协调端不能同时配置调用地址和监听端口。", "quota");
  }
}

function validateRouteQuotaGroups(config: AggregatorConfig, groupIds: Set<string>): void {
  for (const route of config.routes) {
    if (!route.quotaGroupId) continue;
    if (!config.quota) {
      throw new AggregatorConfigError(
        `路由「${route.name}」引用了额度组，但尚未配置额度。`,
        "routes",
      );
    }
    if (!groupIds.has(route.quotaGroupId)) {
      throw new AggregatorConfigError(
        `路由「${route.name}」引用的额度组不存在：${route.quotaGroupId}`,
        "routes",
      );
    }
  }
}

function validateModelDynamicConcurrency(
  target: AggregatorTarget,
  concurrencyEnabled: boolean,
): void {
  for (const entry of targetModelEntries(target)) {
    const dynamic = entry.dynamicConcurrency;
    if (!dynamic) continue;
    if (dynamic.enabled && !concurrencyEnabled) {
      throw new AggregatorConfigError(
        `模型 ${entry.endpoint} 启用动态并发度前需先启用任务并发度。`,
        "models",
      );
    }
    let previousPercent = -Infinity;
    let previousConcurrency = Infinity;
    for (const tier of dynamic.tiers ?? []) {
      if (tier.usageRatePercent <= previousPercent) {
        throw new AggregatorConfigError(
          `模型 ${entry.endpoint} 的动态并发度档位 token 使用率上限必须严格递增。`,
          "models",
        );
      }
      if (tier.concurrency > previousConcurrency) {
        throw new AggregatorConfigError(
          `模型 ${entry.endpoint} 的动态并发度档位必须随 token 使用率升高保持并发令牌不增。`,
          "models",
        );
      }
      previousPercent = tier.usageRatePercent;
      previousConcurrency = tier.concurrency;
    }
  }
}

function validateQuota(config: AggregatorConfig): void {
  const quota = config.quota;
  const groupIds = quota ? assertUniqueQuotaGroups(quota.groups) : new Set<string>();
  if (quota) {
    validateCoordinatorSettings(quota, config.port);
  }
  for (const target of config.targets) {
    validateModelDynamicConcurrency(target, quota?.concurrencyEnabled === true);
  }
  validateRouteQuotaGroups(config, groupIds);
}

/** Normalize static/manual target model entries into structured records. */
export function targetModelEntries(target: AggregatorTarget): AggregatorTargetModel[] {
  const entries = target.models ?? [];
  const byEndpoint = new Map<string, AggregatorTargetModel>();
  for (const entry of entries) {
    if (typeof entry === "string") {
      if (!byEndpoint.has(entry)) byEndpoint.set(entry, { endpoint: entry });
      continue;
    }
    byEndpoint.set(entry.endpoint, {
      ...byEndpoint.get(entry.endpoint),
      ...entry,
    });
  }
  return [...byEndpoint.values()];
}

export function targetModelUpstreamIds(target: AggregatorTarget): string[] {
  return targetModelEntries(target).map((entry) => entry.endpoint);
}

function assertSafeBaseUrl(target: AggregatorTarget, config: AggregatorConfig): void {
  let url: URL;
  try {
    url = new URL(target.baseUrl);
  } catch {
    throw new AggregatorConfigError(`目标「${target.name}」的 Base URL 不是合法地址。`, "baseUrl");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new AggregatorConfigError(`目标「${target.name}」仅支持 http/https。`, "baseUrl");
  }
  if (url.username || url.password) {
    throw new AggregatorConfigError(
      `目标「${target.name}」的 URL 中不能内嵌凭据，请改用认证配置。`,
      "baseUrl",
    );
  }
  if (target.sourceType === "ark" && hasLegacyArkWireVersionPath(target.baseUrl)) {
    throw new AggregatorConfigError(
      `目标「${target.name}」的方舟 Base URL 应填写公共前缀（如 https://ark-cn-beijing.bytedance.net/api），不要包含 /v3；不同 Wire API 的后缀会自动拼接。`,
      "baseUrl",
    );
  }
  // Refuse to point a target back at the aggregator itself (forwarding loop).
  const listenPort = config.port;
  const targetPort = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  const hostIsLoopback = LOOPBACK_HOSTS.has(url.hostname) || url.hostname === "localhost";
  if (hostIsLoopback && targetPort === listenPort) {
    throw new AggregatorConfigError(
      `目标「${target.name}」指向了聚合代理自身（端口 ${listenPort}），会造成转发循环。`,
      "baseUrl",
    );
  }
}

function validateTargetAuth(target: AggregatorTarget): void {
  const auth = target.auth;
  if (auth.type === "none") return;
  if (!auth.secretRef && !auth.envKey) {
    throw new AggregatorConfigError(
      `目标「${target.name}」的认证缺少密钥引用或环境变量名。`,
      "auth",
    );
  }
}

// oxlint-disable-next-line complexity -- Validates Ark manual models, structured endpoint fields, duplicates and optional per-model limits in one place.
function validateTargetModels(target: AggregatorTarget): void {
  if (target.sourceType === "ark" && target.modelsUrl) {
    throw new AggregatorConfigError(
      `目标「${target.name}」为方舟源，不支持模型列表地址，请手动添加模型。`,
      "modelsUrl",
    );
  }
  const seenEndpoints = new Set<string>();
  for (const entry of target.models ?? []) {
    const endpoint = typeof entry === "string" ? entry : entry.endpoint;
    if (!endpoint) continue;
    if (seenEndpoints.has(endpoint)) {
      const keyLabel = target.sourceType === "ark" ? "模型接入点" : "模型 ID ";
      throw new AggregatorConfigError(
        `目标「${target.name}」的${keyLabel}重复：${endpoint}`,
        "models",
      );
    }
    seenEndpoints.add(endpoint);
  }
  if (target.match) validatePattern(targetToRoute(target, target.match));
  if (target.modelsUrl) {
    let url: URL;
    try {
      url = new URL(target.modelsUrl);
    } catch {
      throw new AggregatorConfigError(
        `目标「${target.name}」的模型列表地址不是合法 URL。`,
        "modelsUrl",
      );
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new AggregatorConfigError(
        `目标「${target.name}」的模型列表地址仅支持 http/https。`,
        "modelsUrl",
      );
    }
    if (url.username || url.password) {
      throw new AggregatorConfigError(
        `目标「${target.name}」的模型列表地址不能内嵌凭据。`,
        "modelsUrl",
      );
    }
  }
  const mapping = target.modelMapping;
  if (!mapping) return;
  const seen = new Map<string, string>();
  for (const [upstream, exposed] of Object.entries(mapping.renames ?? {})) {
    if (seen.has(exposed)) {
      throw new AggregatorConfigError(
        `目标「${target.name}」的模型映射把 ${seen.get(exposed)} 与 ${upstream} 映射到同一个名称 ${exposed}。`,
        "modelMapping",
      );
    }
    seen.set(exposed, upstream);
  }
  const exposedNames = new Map<string, string>();
  const knownUpstreams = new Set([
    ...targetModelUpstreamIds(target),
    ...Object.keys(mapping.renames ?? {}),
  ]);
  for (const upstream of knownUpstreams) {
    const exposed = mapUpstreamModelId(target, upstream);
    const previous = exposedNames.get(exposed);
    if (previous && previous !== upstream) {
      throw new AggregatorConfigError(
        `目标「${target.name}」的模型映射把 ${previous} 与 ${upstream} 映射到同一个对外模型名 ${exposed}。`,
        "models",
      );
    }
    exposedNames.set(exposed, upstream);
  }
}

function validateCrossTargetModels(config: AggregatorConfig): void {
  const prefixOwners = new Map<string, AggregatorTarget[]>();
  for (const target of config.targets) {
    const prefix = target.modelMapping?.prefix?.trim();
    if (!prefix) continue;
    const owners = prefixOwners.get(prefix) ?? [];
    owners.push(target);
    prefixOwners.set(prefix, owners);
  }
  for (const [prefix, owners] of prefixOwners) {
    if (owners.length < 2) continue;
    throw new AggregatorConfigError(
      `多个转发目标使用了相同的模型前缀「${prefix}」（${owners
        .map((target) => target.name || target.id)
        .join("、")}），请为每个下游源配置不同前缀。`,
      "modelMapping",
    );
  }
  const ownersByExposed = new Map<string, AggregatorTarget[]>();
  for (const target of config.targets) {
    const renames = target.modelMapping?.renames ?? {};
    const knownUpstreams = new Set([...targetModelUpstreamIds(target), ...Object.keys(renames)]);
    for (const upstream of knownUpstreams) {
      const exposed = mapUpstreamModelId(target, upstream);
      const owners = ownersByExposed.get(exposed) ?? [];
      if (!owners.some((owner) => owner.id === target.id)) owners.push(target);
      ownersByExposed.set(exposed, owners);
    }
  }
  for (const [exposed, owners] of ownersByExposed) {
    if (owners.length < 2) continue;
    throw new AggregatorConfigError(
      `多个转发目标映射到同一个对外模型名「${exposed}」（${owners
        .map((target) => target.name || target.id)
        .join("、")}），请为下游目标配置不同的模型前缀。`,
      "modelMapping",
    );
  }
}

/** Map a downstream model id to the id exposed through the aggregator. */
export function mapUpstreamModelId(target: AggregatorTarget, upstreamId: string): string {
  const mapping = target.modelMapping;
  if (!mapping) return upstreamId;
  const renamed = mapping.renames?.[upstreamId] ?? upstreamId;
  return `${mapping.prefix ?? ""}${renamed}`;
}

/** Reverse the target mapping: an exposed model id to the downstream model id. */
export function resolveUpstreamModelId(target: AggregatorTarget, exposedId: string): string {
  const mapping = target.modelMapping;
  if (!mapping) return exposedId;
  let current = exposedId;
  const prefix = mapping.prefix ?? "";
  let stripped = false;
  if (prefix && current.startsWith(prefix)) {
    current = current.slice(prefix.length);
    stripped = true;
  }
  for (const [upstream, exposed] of Object.entries(mapping.renames ?? {})) {
    if (exposed === current) return upstream;
  }
  return stripped ? current : exposedId;
}

const WILDCARD_ALLOWED = /^[A-Za-z0-9_./:\-*?]+$/;

/** A source is active unless its target-level switch is explicitly disabled. */
export function isTargetEnabled(target: AggregatorTarget): boolean {
  return target.match?.enabled !== false;
}

function targetToRoute(
  target: AggregatorTarget,
  match: AggregatorTargetMatch,
  fallbackPriority = 0,
): AggregatorRoute {
  return {
    id: `target_match_${target.id}`,
    name: `${target.name} 匹配条件`,
    enabled: match.enabled,
    match: match.match,
    pattern: match.pattern,
    priority: match.priority ?? fallbackPriority,
    targetId: target.id,
    ...(match.modelOverride ? { modelOverride: match.modelOverride } : {}),
    ...(match.quotaTpm ? { quotaTpm: match.quotaTpm } : {}),
    ...(match.quotaMaxConcurrency ? { quotaMaxConcurrency: match.quotaMaxConcurrency } : {}),
  };
}

/**
 * Effective route list: legacy standalone routes plus implicit routes derived
 * from each target's match condition. New configs put matching conditions on
 * the target itself and keep `routes` empty.
 */
export function effectiveRoutes(config: AggregatorConfig): AggregatorRoute[] {
  const routes: AggregatorRoute[] = [...config.routes];
  config.targets.forEach((target, index) => {
    if (!target.match || !isTargetEnabled(target)) return;
    routes.push(targetToRoute(target, target.match, 1000 - index));
  });
  return routes;
}

function validatePattern(route: AggregatorRoute): void {
  if (route.match === "wildcard") {
    if (!route.pattern.includes("*")) {
      throw new AggregatorConfigError(`通配规则「${route.name}」必须包含 *。`, "pattern");
    }
    if (!WILDCARD_ALLOWED.test(route.pattern)) {
      throw new AggregatorConfigError(
        `通配规则「${route.name}」含不支持的字符，仅允许字母数字与 _./:-*?。`,
        "pattern",
      );
    }
    if (route.pattern.length > 512) throw new AggregatorConfigError("匹配值过长。", "pattern");
  }
  if (route.match === "prefix" && route.pattern.length > 512) {
    throw new AggregatorConfigError("前缀匹配值过长。", "pattern");
  }
}

/** Restricted glob: every char is literal except `*` (matches any run) and `?` (one char). */
export function wildcardToRegExp(pattern: string): RegExp {
  let source = "^";
  for (const char of pattern) {
    if (char === "*") source += ".*";
    else if (char === "?") source += ".";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  source += "$";
  return new RegExp(source);
}

export function routeMatchesModel(route: AggregatorRoute, model: string): boolean {
  if (!route.enabled) return false;
  switch (route.match) {
    case "exact":
      return route.pattern === model;
    case "prefix":
      return model.startsWith(route.pattern);
    case "wildcard":
      return wildcardToRegExp(route.pattern).test(model);
    default:
      return false;
  }
}

/** Enabled rules ordered by priority desc, stable for equal priority (list order preserved). */
export function orderedRoutes(routes: AggregatorRoute[]): AggregatorRoute[] {
  return routes
    .map((route, index) => ({ route, index }))
    .filter(({ route }) => route.enabled)
    .sort((a, b) => b.route.priority - a.route.priority || a.index - b.index)
    .map(({ route }) => route);
}

export interface ResolvedRoute {
  route: AggregatorRoute;
  target: AggregatorTarget;
  /** Model id actually sent upstream. */
  upstreamModel: string;
  modelChanged: boolean;
}

export function resolveRoute(
  config: AggregatorConfig,
  model: string | undefined,
): ResolvedRoute | undefined {
  if (model !== undefined && model.length > 0) {
    for (const route of orderedRoutes(effectiveRoutes(config))) {
      if (!routeMatchesModel(route, model)) continue;
      const target = config.targets.find((item) => item.id === route.targetId);
      if (!target || !isTargetEnabled(target)) continue;
      const upstreamModel = route.modelOverride ?? resolveUpstreamModelId(target, model);
      return { route, target, upstreamModel, modelChanged: upstreamModel !== model };
    }
    return undefined;
  }
  // Requests without a model field may use the configured default target.
  if (config.defaultTargetId) {
    const target = config.targets.find((item) => item.id === config.defaultTargetId);
    if (target && isTargetEnabled(target)) {
      return {
        route: {
          id: "__default__",
          name: "默认目标",
          enabled: true,
          match: "exact",
          pattern: "",
          priority: Number.MIN_SAFE_INTEGER,
          targetId: target.id,
        },
        target,
        upstreamModel: model ?? "",
        modelChanged: false,
      };
    }
  }
  return undefined;
}

/**
 * Build the upstream URL by replacing the incoming `/v1` entry prefix with the
 * target base path. `/v1/responses` -> `<basePath>/responses`; query preserved.
 * A base of `http://ark/api/v3` yields `http://ark/api/v3/responses`.
 */
export function buildUpstreamUrl(baseUrl: string, incomingPathname: string, search = ""): string {
  const base = new URL(baseUrl);
  const basePath = base.pathname.replace(/\/+$/, "");
  let suffix = incomingPathname;
  if (suffix === "/v1") suffix = "/";
  else if (suffix.startsWith("/v1/")) suffix = suffix.slice(3); // keep leading "/"
  if (!suffix.startsWith("/")) suffix = "/" + suffix;
  const joined = basePath + suffix;
  const out = new URL(base.origin);
  out.pathname = joined || "/";
  out.search = search;
  return out.toString();
}

function wireApiPath(protocol: AggregatorWireApi): string {
  if (protocol === "messages") return "/messages";
  if (protocol === "chat_completions") return "/chat/completions";
  return "/responses";
}

function resolveTargetFinalUrl(target: AggregatorTarget, protocol: AggregatorWireApi): string {
  if (target.sourceType) {
    const baseUrl = normalizeAggregatorBaseUrl(target.sourceType, target.baseUrl);
    return resolveAggregatorTargetUrl({ sourceType: target.sourceType, baseUrl }, protocol);
  }
  return buildUpstreamUrl(target.baseUrl, `/v1${wireApiPath(protocol)}`);
}

export function explainRoute(config: AggregatorConfig, model: string): AggregatorRouteTest {
  const resolved = resolveRoute(config, model);
  if (!resolved) {
    return { model, matched: false, error: `没有匹配模型「${model}」的启用路由。` };
  }
  const protocols = normalizeAggregatorWireApis(resolved.target);
  const finalUrls = protocols.map((protocol) => ({
    protocol,
    url: resolveTargetFinalUrl(resolved.target, protocol),
  }));
  return {
    model,
    matched: true,
    routeId: resolved.route.id,
    routeName: resolved.route.name,
    match: resolved.route.match,
    pattern: resolved.route.pattern,
    targetId: resolved.target.id,
    targetName: resolved.target.name,
    ...(finalUrls.length === 1 ? { finalUrl: finalUrls[0]!.url } : { finalUrls }),
    upstreamModel: resolved.upstreamModel || undefined,
    modelChanged: resolved.modelChanged,
  };
}

let idCounter = 0;
export function makeId(prefix: string): string {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter}_${Math.random().toString(36).slice(2, 8)}`;
}

export function defaultAggregatorConfig(port = 8791): AggregatorConfig {
  return {
    version: 1,
    name: "聚合模型",
    mode: "local",
    host: "127.0.0.1",
    port,
    autostart: true,
    targets: [
      {
        id: "ferry",
        name: "Ferry 本机网关",
        sourceType: "ferry",
        baseUrl: "http://127.0.0.1:8790/v1",
        wireApi: "responses",
        wireApis: [...AGGREGATOR_WIRE_APIS],
        auth: { type: "bearer", secretRef: "ferry" },
        match: {
          enabled: true,
          match: "prefix",
          pattern: "ferry-",
          priority: 100,
        },
      },
      {
        id: "ark",
        name: "团队方舟",
        sourceType: "ark",
        baseUrl: "https://ark-cn-beijing.bytedance.net/api",
        wireApi: "responses",
        wireApis: [...AGGREGATOR_WIRE_APIS],
        auth: { type: "bearer", secretRef: "ark" },
        modelMapping: { prefix: "ark-" },
        match: {
          enabled: true,
          match: "prefix",
          pattern: "ark-",
          priority: 90,
        },
      },
    ],
    routes: [],
  };
}
