import {
  MODEL_AGGREGATOR_DEFAULT_PORT,
  MODEL_AGGREGATOR_MAX_BODY_BYTES,
  type AggregatorAuth,
  type AggregatorConfig,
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

export interface AggregatorRouteDraft {
  id: string;
  name: string;
  match: AggregatorRoute["match"];
  pattern: string;
  priority: string;
  targetId: string;
  modelOverride: string;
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
}

let draftCounter = 0;

export function newDraftId(prefix: string): string {
  draftCounter += 1;
  return `${prefix}-draft-${Date.now().toString(36)}-${draftCounter}`;
}

export function secretRefForTarget(targetId: string): string {
  return `target-${targetId}-key`;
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
    enabled: draft.enabled,
  }));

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
  };
  return { config, secrets };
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

/** Lightweight client-side validation; the daemon repeats the authoritative checks. */
export function validateForm(form: AggregatorFormState): FormIssue[] {
  const { issues: targetIssues, ids } = validateTargets(form);
  return [...validateListen(form), ...targetIssues, ...validateRoutes(form, ids)];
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
