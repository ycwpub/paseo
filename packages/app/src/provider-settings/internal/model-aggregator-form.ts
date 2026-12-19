import {
  MODEL_AGGREGATOR_DEFAULT_OUTPUT_RESERVE_TOKENS,
  MODEL_AGGREGATOR_DEFAULT_PORT,
  MODEL_AGGREGATOR_DEFAULT_QUOTA_MAX_WAIT_MS,
  MODEL_AGGREGATOR_DEFAULT_QUOTA_SAFETY_RATIO,
  MODEL_AGGREGATOR_MAX_BODY_BYTES,
  MODEL_AGGREGATOR_MAX_QUOTA_WAIT_MS,
  type AggregatorAuth,
  type AggregatorConfig,
  type AggregatorQuotaGroup,
  type AggregatorRoute,
  type AggregatorTarget,
  type ModelAggregatorStatus,
} from "@getpaseo/protocol/model-aggregator";

export interface AggregatorTargetDraft {
  id: string;
  name: string;
  baseUrl: string;
  authKind: "none" | "bearer" | "header";
  headerName: string;
  valuePrefix: string;
  secretRef: string;
  /** Plaintext entered this session. Empty means "keep the stored secret". */
  secretInput: string;
  secretConfigured: boolean;
}

export interface AggregatorQuotaGroupDraft {
  key?: string;
  id: string;
  name: string;
  tpm: string;
}

export type AggregatorQuotaCoordinatorMode = "local" | "client" | "host";

export interface AggregatorRouteDraft {
  id: string;
  name: string;
  match: AggregatorRoute["match"];
  pattern: string;
  priority: string;
  targetId: string;
  modelOverride: string;
  quotaGroupId: string;
  enabled: boolean;
}

export interface AggregatorFormState {
  name: string;
  host: string;
  port: string;
  nodePath: string;
  autostart: boolean;
  defaultTargetId: string;
  maxBodyBytes: string;
  targets: AggregatorTargetDraft[];
  routes: AggregatorRouteDraft[];
  quotaEnabled: boolean;
  quotaMaxWaitMs: string;
  quotaSafetyRatio: string;
  quotaOutputReserveTokens: string;
  quotaGroups: AggregatorQuotaGroupDraft[];
  quotaCoordinatorMode: AggregatorQuotaCoordinatorMode;
  quotaCoordinatorUrl: string;
  quotaCoordinatorServeHost: string;
  quotaCoordinatorServePort: string;
  quotaCoordinatorSecretRef: string;
  quotaCoordinatorSecretInput: string;
  quotaCoordinatorSecretConfigured: boolean;
  quotaCoordinatorFallbackLocal: boolean;
}

let draftCounter = 0;

export function newDraftId(prefix: string): string {
  draftCounter += 1;
  return `${prefix}-draft-${Date.now().toString(36)}-${draftCounter}`;
}

export function secretRefForTarget(targetId: string): string {
  return `target-${targetId}-key`;
}

export const QUOTA_COORDINATOR_SECRET_REF = "quota-coordinator";

export function createEmptyQuotaGroup(): AggregatorQuotaGroupDraft {
  return {
    key: newDraftId("quota"),
    id: newDraftId("quota"),
    name: "",
    tpm: "",
  };
}

export function createEmptyTarget(): AggregatorTargetDraft {
  const id = newDraftId("target");
  return {
    id,
    name: "",
    baseUrl: "",
    authKind: "bearer",
    headerName: "",
    valuePrefix: "Bearer ",
    secretRef: secretRefForTarget(id),
    secretInput: "",
    secretConfigured: false,
  };
}

export function createEmptyRoute(targetId = ""): AggregatorRouteDraft {
  return {
    id: newDraftId("route"),
    name: "",
    match: "prefix",
    pattern: "",
    priority: "0",
    targetId,
    modelOverride: "",
    quotaGroupId: "",
    enabled: true,
  };
}

export function createDefaultFormState(): AggregatorFormState {
  return {
    name: "Paseo 透明聚合",
    host: "127.0.0.1",
    port: String(MODEL_AGGREGATOR_DEFAULT_PORT),
    nodePath: "",
    autostart: true,
    defaultTargetId: "",
    maxBodyBytes: String(128 * 1024 * 1024),
    targets: [],
    routes: [],
    quotaEnabled: false,
    quotaMaxWaitMs: String(MODEL_AGGREGATOR_DEFAULT_QUOTA_MAX_WAIT_MS),
    quotaSafetyRatio: String(MODEL_AGGREGATOR_DEFAULT_QUOTA_SAFETY_RATIO),
    quotaOutputReserveTokens: String(MODEL_AGGREGATOR_DEFAULT_OUTPUT_RESERVE_TOKENS),
    quotaGroups: [],
    quotaCoordinatorMode: "local",
    quotaCoordinatorUrl: "",
    quotaCoordinatorServeHost: "127.0.0.1",
    quotaCoordinatorServePort: "",
    quotaCoordinatorSecretRef: QUOTA_COORDINATOR_SECRET_REF,
    quotaCoordinatorSecretInput: "",
    quotaCoordinatorSecretConfigured: false,
    quotaCoordinatorFallbackLocal: true,
  };
}

function authFromDraft(draft: AggregatorTargetDraft): AggregatorAuth {
  if (draft.authKind === "none") return { type: "none" };
  if (draft.authKind === "bearer") {
    return { type: "bearer", secretRef: draft.secretRef || secretRefForTarget(draft.id) };
  }
  return {
    type: "header",
    headerName: draft.headerName.trim(),
    secretRef: draft.secretRef || secretRefForTarget(draft.id),
    ...(draft.valuePrefix ? { valuePrefix: draft.valuePrefix } : {}),
  };
}

/** Build the save payload. `secrets` only contains newly typed non-empty secrets. */
export function buildSavePayload(form: AggregatorFormState): {
  config: AggregatorConfig;
  secrets: Record<string, string>;
} {
  const secrets: Record<string, string> = {};
  const targets: AggregatorTarget[] = form.targets.map((draft) => {
    const auth = authFromDraft(draft);
    if (draft.secretInput.trim() && auth.type !== "none") {
      secrets[auth.secretRef] = draft.secretInput;
    }
    return {
      id: draft.id,
      name: draft.name.trim() || draft.id,
      baseUrl: draft.baseUrl.trim(),
      auth,
    };
  });

  const routes: AggregatorRoute[] = form.routes.map((draft) => ({
    id: draft.id,
    name: draft.name.trim(),
    match: draft.match,
    pattern: draft.pattern.trim(),
    priority: Number.parseInt(draft.priority, 10) || 0,
    targetId: draft.targetId,
    ...(draft.modelOverride.trim() ? { modelOverride: draft.modelOverride.trim() } : {}),
    ...(draft.quotaGroupId ? { quotaGroupId: draft.quotaGroupId } : {}),
    enabled: draft.enabled,
  }));

  const groups: AggregatorQuotaGroup[] = form.quotaGroups.map((draft) => ({
    id: draft.id.trim() || draft.name.trim(),
    name: draft.name.trim() || draft.id.trim(),
    tpm: Number.parseInt(draft.tpm, 10) || 0,
  }));
  const secretRef = form.quotaCoordinatorSecretRef.trim() || QUOTA_COORDINATOR_SECRET_REF;
  const coordinatorActive = form.quotaCoordinatorMode !== "local";
  if (coordinatorActive && form.quotaCoordinatorSecretInput.trim()) {
    secrets[secretRef] = form.quotaCoordinatorSecretInput.trim();
  }
  const maxWaitMs = Number.parseInt(form.quotaMaxWaitMs, 10);
  const safetyRatio = Number.parseFloat(form.quotaSafetyRatio);
  const outputReserveTokens = Number.parseInt(form.quotaOutputReserveTokens, 10);
  const coordinatorUrl = form.quotaCoordinatorUrl.trim();
  const servePort = Number.parseInt(form.quotaCoordinatorServePort, 10);
  const quota: NonNullable<AggregatorConfig["quota"]> = {
    enabled: form.quotaEnabled,
    maxWaitMs: Number.isFinite(maxWaitMs) ? maxWaitMs : MODEL_AGGREGATOR_DEFAULT_QUOTA_MAX_WAIT_MS,
    safetyRatio: Number.isFinite(safetyRatio)
      ? safetyRatio
      : MODEL_AGGREGATOR_DEFAULT_QUOTA_SAFETY_RATIO,
    outputReserveTokens: Number.isFinite(outputReserveTokens)
      ? outputReserveTokens
      : MODEL_AGGREGATOR_DEFAULT_OUTPUT_RESERVE_TOKENS,
    groups,
    ...(form.quotaCoordinatorMode === "client"
      ? {
          ...(coordinatorUrl ? { coordinatorUrl } : {}),
          coordinatorSecretRef: secretRef,
          coordinatorFallbackLocal: form.quotaCoordinatorFallbackLocal,
        }
      : {}),
    ...(form.quotaCoordinatorMode === "host"
      ? {
          coordinatorServeHost: form.quotaCoordinatorServeHost.trim() || "127.0.0.1",
          ...(Number.isFinite(servePort) ? { coordinatorServePort: servePort } : {}),
          coordinatorSecretRef: secretRef,
        }
      : {}),
  };

  const config: AggregatorConfig = {
    version: 1,
    name: form.name.trim() || "Paseo 透明聚合",
    host: form.host.trim() || "127.0.0.1",
    port: Number.parseInt(form.port, 10) || MODEL_AGGREGATOR_DEFAULT_PORT,
    ...(form.nodePath.trim() ? { nodePath: form.nodePath.trim() } : {}),
    autostart: form.autostart,
    defaultTargetId: form.defaultTargetId || "",
    maxBodyBytes: Number.parseInt(form.maxBodyBytes, 10) || 128 * 1024 * 1024,
    targets,
    routes,
    quota,
  };
  return { config, secrets };
}

function coordinatorModeFromQuota(
  quota: AggregatorConfig["quota"],
): AggregatorQuotaCoordinatorMode {
  if (quota?.coordinatorUrl) return "client";
  if (quota?.coordinatorServePort !== undefined) return "host";
  return "local";
}

function quotaLimitsDraftFromStatus(quota: AggregatorConfig["quota"]) {
  return {
    quotaEnabled: quota?.enabled ?? false,
    quotaMaxWaitMs: String(quota?.maxWaitMs ?? MODEL_AGGREGATOR_DEFAULT_QUOTA_MAX_WAIT_MS),
    quotaSafetyRatio: String(quota?.safetyRatio ?? MODEL_AGGREGATOR_DEFAULT_QUOTA_SAFETY_RATIO),
    quotaOutputReserveTokens: String(
      quota?.outputReserveTokens ?? MODEL_AGGREGATOR_DEFAULT_OUTPUT_RESERVE_TOKENS,
    ),
    quotaGroups: (quota?.groups ?? []).map((group) => ({
      key: newDraftId("quota"),
      id: group.id,
      name: group.name,
      tpm: String(group.tpm),
    })),
  };
}

function quotaCoordinatorDraftFromStatus(
  quota: AggregatorConfig["quota"],
  status: ModelAggregatorStatus,
) {
  return {
    quotaCoordinatorMode: coordinatorModeFromQuota(quota),
    quotaCoordinatorUrl: quota?.coordinatorUrl ?? "",
    quotaCoordinatorServeHost: quota?.coordinatorServeHost ?? "127.0.0.1",
    quotaCoordinatorServePort:
      quota?.coordinatorServePort !== undefined ? String(quota.coordinatorServePort) : "",
    quotaCoordinatorSecretRef: quota?.coordinatorSecretRef ?? QUOTA_COORDINATOR_SECRET_REF,
    quotaCoordinatorSecretInput: "",
    quotaCoordinatorSecretConfigured: status.quotaSecretConfigured ?? false,
    quotaCoordinatorFallbackLocal: quota?.coordinatorFallbackLocal ?? true,
  };
}

function quotaDraftFromStatus(quota: AggregatorConfig["quota"], status: ModelAggregatorStatus) {
  return {
    ...quotaLimitsDraftFromStatus(quota),
    ...quotaCoordinatorDraftFromStatus(quota, status),
  };
}

/** Populate the editor from a sanitized status snapshot. */
export function formFromStatus(status: ModelAggregatorStatus | null): AggregatorFormState {
  if (!status?.config) return createDefaultFormState();
  const c = status.config;
  const secretById = new Map((status.targets ?? []).map((t) => [t.id, t.secretConfigured]));
  const targets: AggregatorTargetDraft[] = c.targets.map((pub) => {
    const auth = pub.auth;
    const base: AggregatorTargetDraft = {
      id: pub.id,
      name: pub.name,
      baseUrl: pub.baseUrl,
      authKind: auth.type,
      headerName: auth.type === "header" ? auth.headerName : "",
      valuePrefix: auth.type === "header" ? (auth.valuePrefix ?? "") : "Bearer ",
      secretRef: auth.type === "none" ? secretRefForTarget(pub.id) : auth.secretRef,
      secretInput: "",
      secretConfigured: secretById.get(pub.id) ?? false,
    };
    return base;
  });
  const routes: AggregatorRouteDraft[] = c.routes.map((r) => ({
    id: r.id,
    name: r.name,
    match: r.match,
    pattern: r.pattern,
    priority: String(r.priority),
    targetId: r.targetId,
    modelOverride: r.modelOverride ?? "",
    quotaGroupId: r.quotaGroupId ?? "",
    enabled: r.enabled,
  }));
  return {
    name: c.name,
    host: c.host,
    port: String(c.port),
    nodePath: c.nodePath ?? "",
    autostart: c.autostart,
    defaultTargetId: c.defaultTargetId ?? "",
    maxBodyBytes: String(c.maxBodyBytes ?? MODEL_AGGREGATOR_MAX_BODY_BYTES),
    targets,
    routes,
    ...quotaDraftFromStatus(c.quota, status),
  };
}

export interface FormIssue {
  field: string;
  message: string;
}

function validateListen(form: AggregatorFormState): FormIssue[] {
  const issues: FormIssue[] = [];
  const host = form.host.trim();
  if (host !== "127.0.0.1" && host !== "localhost") {
    issues.push({ field: "host", message: "首期仅支持回环地址 127.0.0.1 / localhost。" });
  }
  const port = Number.parseInt(form.port, 10);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    issues.push({ field: "port", message: "端口需为 1024–65535 的整数。" });
  }
  return issues;
}

function validateTargets(form: AggregatorFormState): { issues: FormIssue[]; ids: Set<string> } {
  const issues: FormIssue[] = [];
  const ids = new Set<string>();
  if (form.targets.length === 0) {
    issues.push({ field: "targets", message: "至少配置一个转发目标。" });
  }
  for (const target of form.targets) {
    if (ids.has(target.id)) {
      issues.push({ field: "targets", message: `目标 ID 重复：${target.id}` });
    }
    ids.add(target.id);
    if (!/^https?:\/\/.+/i.test(target.baseUrl.trim())) {
      issues.push({
        field: `target:${target.id}`,
        message: `目标 ${target.name || target.id} 的 Base URL 非法。`,
      });
    }
    if (/:\/\/[^/\s:@]+:[^/\s@]+@/.test(target.baseUrl)) {
      issues.push({ field: `target:${target.id}`, message: "Base URL 不能内嵌用户名/密码。" });
    }
    if (target.authKind === "header" && !target.headerName.trim()) {
      issues.push({
        field: `target:${target.id}`,
        message: `目标 ${target.name || target.id} 的认证头名称必填。`,
      });
    }
  }
  return { issues, ids };
}

function validateRoutes(form: AggregatorFormState, targetIds: Set<string>): FormIssue[] {
  const issues: FormIssue[] = [];
  for (const route of form.routes) {
    if (!targetIds.has(route.targetId)) {
      issues.push({
        field: `route:${route.id}`,
        message: `路由 ${route.name || route.pattern} 引用了不存在的目标。`,
      });
    }
    if (!route.pattern.trim()) {
      issues.push({ field: `route:${route.id}`, message: "路由匹配模式不能为空。" });
    }
    if (route.match === "wildcard" && !route.pattern.includes("*")) {
      issues.push({ field: `route:${route.id}`, message: "通配路由必须包含 *。" });
    }
  }
  if (form.defaultTargetId && !targetIds.has(form.defaultTargetId)) {
    issues.push({ field: "defaultTargetId", message: "默认目标不存在。" });
  }
  return issues;
}

function collectQuotaGroups(groups: AggregatorQuotaGroupDraft[]): {
  issues: FormIssue[];
  groupIds: Set<string>;
} {
  const issues: FormIssue[] = [];
  const groupIds = new Set<string>();
  for (const group of groups) {
    const id = group.id.trim();
    if (!id) {
      issues.push({ field: `quota-group:${group.id}`, message: "额度组 ID 必填。" });
    } else if (groupIds.has(id)) {
      issues.push({ field: `quota-group:${group.id}`, message: `额度组 ID 重复：${id}` });
    }
    if (id) groupIds.add(id);
    const tpm = Number.parseInt(group.tpm, 10);
    if (!Number.isInteger(tpm) || tpm < 1 || tpm > 100_000_000) {
      issues.push({
        field: `quota-group:${group.id}`,
        message: `额度组 ${group.name || id || "未命名"} 的每分钟 token 数需为 1–100000000 的整数。`,
      });
    }
  }
  return { issues, groupIds };
}

function validateQuotaLimits(form: AggregatorFormState): FormIssue[] {
  const issues: FormIssue[] = [];
  const maxWait = Number.parseInt(form.quotaMaxWaitMs, 10);
  if (!Number.isInteger(maxWait) || maxWait < 0 || maxWait > MODEL_AGGREGATOR_MAX_QUOTA_WAIT_MS) {
    issues.push({
      field: "quotaMaxWaitMs",
      message: `等待上限需为 0–${MODEL_AGGREGATOR_MAX_QUOTA_WAIT_MS} 毫秒的整数。`,
    });
  }
  const ratio = Number(form.quotaSafetyRatio);
  if (!Number.isFinite(ratio) || ratio < 0.1 || ratio > 1) {
    issues.push({ field: "quotaSafetyRatio", message: "安全系数需在 0.1–1 之间。" });
  }
  const reserve = Number.parseInt(form.quotaOutputReserveTokens, 10);
  if (!Number.isInteger(reserve) || reserve < 0 || reserve > 1_000_000) {
    issues.push({
      field: "quotaOutputReserveTokens",
      message: "输出预留 token 数需为 0–1000000 的整数。",
    });
  }
  return issues;
}

function validateCoordinatorFields(form: AggregatorFormState): FormIssue[] {
  const issues: FormIssue[] = [];
  if (
    form.quotaCoordinatorMode !== "local" &&
    !form.quotaCoordinatorSecretConfigured &&
    !form.quotaCoordinatorSecretInput.trim()
  ) {
    issues.push({
      field: "quotaCoordinatorSecret",
      message: "配置共享额度协调端时必须填写共享密钥。",
    });
  }
  if (form.quotaCoordinatorMode === "client") {
    const url = form.quotaCoordinatorUrl.trim();
    if (!/^https?:\/\/.+/i.test(url)) {
      issues.push({
        field: "quotaCoordinatorUrl",
        message: "共享额度协调端地址需为 http/https URL。",
      });
    } else if (/:\/\/[^/\s:@]+:[^/\s@]+@/.test(url)) {
      issues.push({ field: "quotaCoordinatorUrl", message: "协调端地址不能内嵌用户名/密码。" });
    }
  }
  if (form.quotaCoordinatorMode === "host") {
    const host = form.quotaCoordinatorServeHost.trim();
    if (!/^[A-Za-z0-9.\-:[\]]+$/u.test(host)) {
      issues.push({
        field: "quotaCoordinatorServeHost",
        message: "共享额度协调端监听地址格式非法。",
      });
    }
    const port = Number.parseInt(form.quotaCoordinatorServePort, 10);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      issues.push({
        field: "quotaCoordinatorServePort",
        message: "共享额度协调端端口需为 1024–65535 的整数。",
      });
    } else if (port === (Number.parseInt(form.port, 10) || MODEL_AGGREGATOR_DEFAULT_PORT)) {
      issues.push({
        field: "quotaCoordinatorServePort",
        message: "共享额度协调端端口不能与聚合代理监听端口相同。",
      });
    }
  }
  return issues;
}

function validateRouteQuotaGroups(
  routes: AggregatorRouteDraft[],
  groupIds: Set<string>,
): FormIssue[] {
  const issues: FormIssue[] = [];
  for (const route of routes) {
    if (route.quotaGroupId && !groupIds.has(route.quotaGroupId)) {
      issues.push({
        field: `route:${route.id}`,
        message: `路由 ${route.name || route.pattern} 引用的额度组不存在。`,
      });
    }
  }
  return issues;
}

function validateQuota(form: AggregatorFormState): FormIssue[] {
  const { issues, groupIds } = collectQuotaGroups(form.quotaGroups);
  return [
    ...issues,
    ...validateQuotaLimits(form),
    ...validateCoordinatorFields(form),
    ...validateRouteQuotaGroups(form.routes, groupIds),
  ];
}

/** Lightweight client-side validation; the daemon repeats the authoritative checks. */
export function validateForm(form: AggregatorFormState): FormIssue[] {
  const { issues: targetIssues, ids } = validateTargets(form);
  return [
    ...validateListen(form),
    ...targetIssues,
    ...validateRoutes(form, ids),
    ...validateQuota(form),
  ];
}

/** Move a route by delta in the editor list (visual ordering only; priority decides runtime order). */
export function moveDraft<T>(items: T[], index: number, delta: number): T[] {
  const next = [...items];
  const target = index + delta;
  if (target < 0 || target >= next.length) return next;
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item);
  return next;
}
