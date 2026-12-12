import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import {
  toneFromUsedPct,
  unavailable,
  type UsageSourceRegistration,
  type UsageScope,
  type UsageReport,
  type UsageWindow,
  type UsageBalance,
  type UsageDetail,
} from "@getpaseo/plugin/server/usage";

const inputSchema = z.object({
  origin: z.string(),
  providerId: z.string().optional(),
  model: z.string().optional(),
  credential: z.string(),
  routingBasis: z.literal("configured-group").optional(),
});
type Input = z.infer<typeof inputSchema>;
const fingerprintSchema = z.object({
  name: z.literal("magpie"),
  apis: z.array(z.string()).refine((apis) => apis.includes("/v1/magpie/quotas")),
});
type RecordValue = Record<string, unknown>;
export interface MagpieUsageOptions {
  env?: () => NodeJS.ProcessEnv;
  readText?: (path: string) => Promise<string>;
  fetchApi?: typeof fetch;
}
function record(value: unknown): RecordValue {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as RecordValue) : {};
}
function string(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
function firstString(...values: unknown[]): string | undefined {
  return values.map(string).find((value) => value !== undefined);
}
function homeFor(env: NodeJS.ProcessEnv): string {
  return env.HOME || env.USERPROFILE || homedir();
}
function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
function list(value: unknown): RecordValue[] {
  const items = Array.isArray(value) ? value : record(value).data;
  return Array.isArray(items) ? items.map(record) : [];
}
function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}
export function safeOrigin(value: string | undefined): string | undefined {
  if (!value?.trim()) return undefined;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `http://${value}`);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : undefined;
  } catch {
    return undefined;
  }
}
function modelRef(value: string | undefined): {
  model?: string;
  providerId?: string;
  magpie: boolean;
} {
  const clean = value
    ?.replace(/\[[^\]]+\]\s*$/, "")
    .replace(/^magpie\//i, "")
    .trim();
  const parts = clean?.split("/");
  return {
    model: clean,
    providerId:
      parts && parts.length > 1 && parts[0]?.toLowerCase() !== "group"
        ? parts[0]?.toLowerCase()
        : undefined,
    magpie: /^magpie\//i.test(value ?? ""),
  };
}
function masked(value: unknown, alias?: unknown): string {
  const secret =
    /^(sk-|rk-|pk-|eyJ|Bearer\s|Basic\s|gh[pou]_|xox[a-z]-|AKIA|AIza|magpie_|mp_)|^[0-9a-f]{24,}$/i;
  const a = string(alias);
  if (a && !a.includes("@") && !secret.test(a)) return a.slice(0, 32);
  const raw = string(value);
  if (!raw) return "Default account";
  if (secret.test(raw)) return "Key account";
  return `${raw.slice(0, 1)}***`;
}
function iso(value: unknown): string | undefined {
  let ms = NaN;
  if (typeof value === "number") ms = value < 1e12 ? value * 1000 : value;
  else if (typeof value === "string") ms = Date.parse(value);
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : undefined;
}

export function createMagpieUsageSource(options: MagpieUsageOptions = {}): UsageSourceRegistration {
  const env = options.env ?? (() => process.env);
  const readText = options.readText ?? ((path: string) => readFile(path, "utf8"));
  const fetchApi = options.fetchApi ?? fetch;
  // Credentials stay in the plugin process, never in persisted account inputs or reports.
  const credentials = new Map<
    string,
    { origin?: string; nativeSessionId?: string; read(): Promise<string | undefined> }
  >();
  const credentialHandles = new Map<string, string>();
  async function json(path: string): Promise<RecordValue> {
    try {
      return record(JSON.parse(await readText(path)));
    } catch {
      return {};
    }
  }
  async function claudeRouting(
    effective: NodeJS.ProcessEnv,
    home: string,
    model: string | undefined,
  ) {
    const path = join(effective.CLAUDE_CONFIG_DIR || join(home, ".claude"), "settings.json");
    const config = await json(path);
    const merged = { ...record(config.env), ...effective };
    const selected = model ?? string(config.model);
    const slot = selected?.toLowerCase();
    const origin = safeOrigin(firstString(merged.MAGPIE_ADDR, merged.ANTHROPIC_BASE_URL));
    return {
      origin,
      model:
        slot && ["opus", "sonnet", "haiku"].includes(slot)
          ? (string(merged[`ANTHROPIC_DEFAULT_${slot.toUpperCase()}_MODEL`]) ?? selected)
          : selected,
      credentialFile: path,
      tokenFromFile: async () => {
        const e = record((await json(path)).env);
        const latest = { ...e, ...effective };
        if (safeOrigin(firstString(latest.MAGPIE_ADDR, latest.ANTHROPIC_BASE_URL)) !== origin)
          return undefined;
        return firstString(e.ANTHROPIC_AUTH_TOKEN, e.ANTHROPIC_API_KEY);
      },
    };
  }
  async function codexRouting(effective: NodeJS.ProcessEnv, home: string) {
    const path = join(effective.CODEX_HOME || join(home, ".codex"), "config.toml");
    async function config() {
      try {
        return record(parseToml(await readText(path)));
      } catch {
        return {};
      }
    }
    const cfg = await config();
    const provider = record(record(cfg.model_providers)[string(cfg.model_provider) ?? ""]);
    const key = string(provider.env_key);
    const origin = safeOrigin(firstString(provider.base_url, cfg.openai_base_url));
    return {
      origin,
      model: string(cfg.model),
      token: key ? effective[key] : undefined,
      credentialFile: path,
      tokenFromFile: async () => {
        const latest = await config();
        const p = record(record(latest.model_providers)[string(latest.model_provider) ?? ""]);
        if (safeOrigin(firstString(p.base_url, latest.openai_base_url)) !== origin)
          return undefined;
        return string(p.experimental_bearer_token);
      },
    };
  }
  async function opencodeRouting(
    effective: NodeJS.ProcessEnv,
    configHome: string,
    known: string | undefined,
  ) {
    const directory = effective.OPENCODE_CONFIG_DIR || join(configHome, "opencode");
    let path = effective.OPENCODE_CONFIG || join(directory, "opencode.json");
    let cfg = await json(path);
    if (!Object.keys(cfg).length && !effective.OPENCODE_CONFIG) {
      path = join(directory, "config.json");
      cfg = await json(path);
    }
    const providers = record(cfg.provider);
    const selected = string(cfg.model)?.split("/")[0];
    let providerName = selected && providers[selected] ? selected : undefined;
    if (!providerName && providers.magpie) providerName = "magpie";
    if (!providerName)
      providerName = Object.keys(providers).find((name) => {
        const p = record(providers[name]);
        return known && safeOrigin(firstString(record(p.options).baseURL, p.baseURL)) === known;
      });
    const provider = record(providers[providerName ?? ""]);
    const configuredModel = string(cfg.model);
    const model =
      providerName && configuredModel?.startsWith(`${providerName}/`)
        ? configuredModel.slice(providerName.length + 1)
        : configuredModel;
    const origin = safeOrigin(firstString(record(provider.options).baseURL, provider.baseURL));
    return {
      origin,
      model,
      credentialFile: path,
      tokenFromFile: async () => {
        const p = record(record((await json(path)).provider)[providerName ?? ""]);
        if (safeOrigin(firstString(record(p.options).baseURL, p.baseURL)) !== origin)
          return undefined;
        return firstString(record(p.options).apiKey, p.apiKey);
      },
    };
  }
  async function sessionRouting(
    scope: Extract<UsageScope, { kind: "session" }>,
    home: string,
    configHome: string,
    known: string | undefined,
  ) {
    const effective = scope.env;
    let model = scope.model;
    let origin = safeOrigin(
      firstString(
        effective.MAGPIE_ADDR,
        effective.ANTHROPIC_BASE_URL,
        effective.OPENAI_BASE_URL,
        effective.GEMINI_API_BASE,
      ),
    );
    let token = firstString(
      effective.MAGPIE_TOKEN,
      effective.MAGPIE_API_KEY,
      effective.ANTHROPIC_AUTH_TOKEN,
      effective.ANTHROPIC_API_KEY,
      effective.OPENAI_API_KEY,
    );
    let credentialFile: string | undefined;
    let tokenFromFile: (() => Promise<string | undefined>) | undefined;
    if (scope.provider === "claude") {
      const configured = await claudeRouting(effective, home, model);
      ({ origin, model, credentialFile, tokenFromFile } = configured);
    } else if (scope.provider === "codex") {
      const configured = await codexRouting(effective, home);
      origin = origin ?? configured.origin;
      model = model ?? configured.model;
      token = firstString(configured.token, token);
      ({ credentialFile, tokenFromFile } = configured);
    } else if (scope.provider === "opencode") {
      const configured = await opencodeRouting(effective, configHome, known);
      origin = origin ?? configured.origin;
      model =
        model && configured.model && model === string((await json(configured.credentialFile)).model)
          ? configured.model
          : (model ?? configured.model);
      ({ credentialFile, tokenFromFile } = configured);
    } else if (scope.provider === "omp") {
      try {
        const config = record(parseYaml(await readText(join(home, ".omp", "agent", "config.yml"))));
        model = model ?? firstString(record(config.models).default, config.default);
      } catch {
        // Missing or invalid optional configuration is not evidence of a gateway route.
      }
    }
    if (!model) {
      const applied = await json(join(configHome, "magpie", "applied.json"));
      model = string(record(record(applied[scope.provider]).fields).model);
    }
    if (!origin && modelRef(model).magpie) origin = known;
    return { origin, model, token, credentialFile, tokenFromFile };
  }
  async function groupRouting(
    model: string | undefined,
    configHome: string,
  ): Promise<{ providerId?: string; routingBasis?: "configured-group" }> {
    if (model?.toLowerCase().startsWith("group/")) {
      const configured = await json(join(configHome, "magpie", "providers.json"));
      const group = list(configured.groups).find(
        (entry) => string(entry.id)?.toLowerCase() === model.slice(6).toLowerCase(),
      );
      const members = Array.isArray(group?.members) ? group.members : [];
      const owners = members.map(
        (member) =>
          modelRef(typeof member === "string" ? member : string(record(member).model)).providerId,
      );
      if (owners.length && owners.every((owner) => owner && owner === owners[0])) {
        return { providerId: owners[0], routingBasis: "configured-group" };
      }
    }
    return {};
  }
  async function globalToken(origin: string | undefined): Promise<string | undefined> {
    const current = env();
    const configHome = current.XDG_CONFIG_HOME || join(homeFor(current), ".config");
    const gateway = await json(join(configHome, "magpie", "gateway.json"));
    if (safeOrigin(firstString(current.MAGPIE_ADDR, gateway.addr)) !== origin) return undefined;
    return firstString(current.MAGPIE_TOKEN, current.MAGPIE_API_KEY);
  }
  async function routing(scope: UsageScope) {
    const effective = scope.kind === "session" ? scope.env : env();
    const home = homeFor(effective);
    const configHome = effective.XDG_CONFIG_HOME || join(home, ".config");
    const gateway = await json(join(configHome, "magpie", "gateway.json"));
    const known = safeOrigin(firstString(effective.MAGPIE_ADDR, gateway.addr));
    const configured =
      scope.kind === "session"
        ? await sessionRouting(scope, home, configHome, known)
        : {
            origin: known,
            model: undefined,
            token: firstString(effective.MAGPIE_TOKEN, effective.MAGPIE_API_KEY),
            credentialFile: undefined,
            tokenFromFile: undefined,
          };
    const { origin, model, token, credentialFile, tokenFromFile } = configured;
    const ref = modelRef(model);
    const group = await groupRouting(ref.model, configHome);
    const providerId = ref.providerId ?? group.providerId;
    const routingBasis = group.routingBasis;
    const nativeSessionId =
      scope.kind === "session"
        ? (string(
            z.object({ nativeSessionId: z.string().optional() }).parse(scope).nativeSessionId,
          ) ?? string(scope.env.MAGPIE_SESSION_ID))
        : undefined;
    const locator = `${scope.kind}:${
      scope.kind === "session" ? scope.provider : "gateway"
    }:${origin}:${ref.providerId ?? ""}:${credentialFile ?? "env"}`;
    // A separate handle for each effective credential avoids borrowing another session's login.
    const identity = `${locator}:${hash(token ?? "file")}:${nativeSessionId ?? ""}`;
    let handle = credentialHandles.get(identity);
    if (!handle) {
      handle = randomUUID();
      credentialHandles.set(identity, handle);
    }
    const captured = token;
    credentials.set(handle, {
      origin,
      nativeSessionId,
      read: async () =>
        scope.kind === "global" ? globalToken(origin) : captured || (await tokenFromFile?.()),
    });
    return {
      origin,
      model: ref.model,
      providerId,
      credential: handle,
      routingBasis,
      sessionKey: nativeSessionId ? hash(nativeSessionId) : undefined,
    };
  }
  async function get(
    origin: string,
    path: string,
    token: string | undefined,
    timeout: number,
  ): Promise<{ status: number; ok: boolean; body: unknown }> {
    async function attempt(auth: boolean) {
      const response = await fetchApi(`${origin}${path}`, {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(timeout),
        headers: {
          Accept: "application/json",
          ...(auth && token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        body = undefined;
      }
      return { status: response.status, ok: response.ok, body };
    }
    const first = await attempt(false);
    return (first.status === 401 || first.status === 403) && token ? attempt(true) : first;
  }
  async function fetchUsage(input: Input): Promise<UsageReport> {
    const origin = safeOrigin(input.origin);
    if (!origin || origin !== input.origin)
      return unavailable({ kind: "no_quota", detail: "Invalid Magpie origin" });
    const credential = credentials.get(input.credential);
    if (!credential)
      return unavailable({
        kind: "no_quota",
        detail: "Rediscover the Magpie account after the plugin restarts",
      });
    if (credential.origin !== origin)
      return unavailable({
        kind: "no_quota",
        detail: "Magpie credential does not belong to this origin",
      });
    try {
      const token = await credential.read();
      const root = await get(origin, "/", token, 1500);
      if (root.status === 401 || root.status === 403)
        return unavailable({ kind: "rejected", status: root.status });
      if (!root.ok || !fingerprintSchema.safeParse(root.body).success)
        return unavailable({
          kind: "no_quota",
          detail: "Configured endpoint is not a Magpie quota gateway",
        });
      const results = await Promise.allSettled([
        get(origin, "/v1/magpie/quotas", token, 8000),
        get(origin, "/v1/magpie/accounts", token, 4000),
        get(origin, "/v1/models", token, 4000),
        get(origin, "/v1/magpie/usage?period=today", token, 4000),
      ]);
      const result = (index: number) => {
        const item = results[index]!;
        return item.status === "fulfilled" ? item.value : undefined;
      };
      const quotas = result(0);
      if (quotas?.status === 401 || quotas?.status === 403)
        return unavailable({ kind: "rejected", status: quotas.status });
      if (!quotas?.ok) return { status: "error", error: "Magpie quota API is unavailable" };
      const { input: routedInput, detail: routingDetail } = await liveRouting(
        input,
        origin,
        token,
        credential.nativeSessionId,
      );
      const report = projectSnapshot(
        routedInput,
        quotas.body,
        result(1)?.body,
        result(2)?.body,
        result(3)?.body,
      );
      return withRoutingDetail(report, routingDetail);
    } catch {
      return {
        status: "error",
        error: "Magpie gateway is unreachable or returned an invalid response",
      };
    }
  }
  async function liveRouting(
    input: Input,
    origin: string,
    token: string | undefined,
    nativeSessionId?: string,
  ): Promise<{ input: Input; detail?: UsageDetail }> {
    if (!nativeSessionId) return { input };
    try {
      const response = await get(
        origin,
        `/v1/magpie/route?session=${encodeURIComponent(nativeSessionId)}`,
        token,
        1500,
      );
      const route = record(record(response.body).route);
      const concrete = modelRef(string(route.model));
      if (response.ok && concrete.providerId) {
        const limited =
          number(route.status) === 429 ||
          list(route.tries).some((attempt) => number(attempt.status) === 429);
        return {
          input: {
            ...input,
            model: concrete.model,
            providerId: concrete.providerId,
            routingBasis: undefined,
          },
          detail: {
            id: "routing",
            label: "Routing",
            value: limited
              ? `Live session route: ${concrete.model}; upstream returned 429 (rate limited)`
              : `Live session route: ${concrete.model}`,
            tone: limited ? "warning" : "default",
          },
        };
      }
      if (response.status === 429)
        return {
          input,
          detail: {
            id: "routing",
            label: "Routing",
            value: "Route API returned 429; configured fallback (not live)",
            tone: "warning",
          },
        };
    } catch {
      // Route lookup failure never licenses an ambiguous group owner.
    }
    return { input };
  }
  function withRoutingDetail(report: UsageReport, detail?: UsageDetail): UsageReport {
    if (report.status === "available" && detail) (report.details ??= []).push(detail);
    return report;
  }
  function projectSnapshot(
    input: Input,
    quotas: unknown,
    accountData: unknown,
    modelData: unknown,
    usageData: unknown,
  ): UsageReport {
    let providerId = input.providerId;
    if (!providerId && input.model) {
      const ref = modelRef(input.model);
      if (ref.model?.startsWith("group/"))
        return unavailable({
          kind: "no_quota",
          detail:
            "Magpie routing group needs a concrete native session route or unambiguous configured provider",
        });
      const owners = new Set(
        list(modelData)
          .filter((model) => string(model.id)?.split("/").pop() === ref.model?.split("/").pop())
          .map(
            (model) =>
              string(model.owned_by)?.toLowerCase() ?? modelRef(string(model.id)).providerId,
          )
          .filter(Boolean),
      );
      if (owners.size !== 1)
        return unavailable({
          kind: "no_quota",
          detail: "Magpie model ownership is ambiguous or unavailable",
        });
      providerId = [...owners][0];
    }
    const accounts = list(accountData);
    const disabled = new Set(
      accounts
        .filter((account) => account.on === false)
        .map(
          (account) =>
            `${string(account.provider)?.toLowerCase()}:${
              string(account.user) ?? string(account.label)
            }`,
        ),
    );
    const entries = list(quotas).filter(
      (entry) =>
        (!providerId || string(entry.provider)?.toLowerCase() === providerId.toLowerCase()) &&
        !disabled.has(`${string(entry.provider)?.toLowerCase()}:${string(entry.user)}`),
    );
    const report = projectEntries(entries, usageData, providerId);
    if (report.status === "available" && input.routingBasis)
      report.details?.push({
        id: "routing",
        label: "Routing",
        value: "Configured group provider; live session route is unavailable",
      });
    return report;
  }
  function projectEntries(
    entries: RecordValue[],
    usageData: unknown,
    providerId: string | undefined,
  ): UsageReport {
    const windows: UsageWindow[] = [];
    const balances: UsageBalance[] = [];
    const details: UsageDetail[] = [];
    const pools = new Set<string>();
    for (const [index, entry] of entries.entries()) {
      const account = masked(entry.user, entry.alias);
      const provider = string(entry.provider)?.toLowerCase() ?? "unknown";
      const identity = hash(`${provider}:${string(entry.user) ?? string(entry.alias) ?? index}`);
      const prefix = `${provider} / ${account}`;
      for (const raw of list(entry.windows)) {
        appendWindow(raw, { identity, prefix, provider }, { windows, balances, details, pools });
      }
      const balance = string(entry.balance);
      if (balance && /^\$\s*[\d,.]+$/.test(balance))
        balances.push({
          id: `${identity}:balance`,
          label: `${prefix} / Balance`,
          unit: "usd",
          remaining: Number(balance.replace(/[$,\s]/g, "")),
        });
    }
    if (!windows.length && !balances.length)
      return unavailable({
        kind: "no_quota",
        detail: "Magpie reports no upstream quota or balance for this account/provider",
      });
    const usage = record(usageData);
    const stats = list(usage.accounts).filter(
      (account) =>
        !providerId || string(account.provider)?.toLowerCase() === providerId.toLowerCase(),
    );
    if (providerId) {
      const recent = entries
        .filter((entry) => iso(entry.lastServedAt))
        .toSorted((a, b) => Date.parse(iso(b.lastServedAt)!) - Date.parse(iso(a.lastServedAt)!))[0];
      const busiest = stats
        .filter((account) => (number(account.calls) ?? 0) > 0)
        .toSorted((a, b) => (number(b.calls) ?? 0) - (number(a.calls) ?? 0))[0];
      let active: string | undefined;
      if (recent) active = masked(recent.user, recent.alias);
      else if (busiest) active = masked(busiest.account ?? busiest.name);
      if (active)
        details.push({
          id: "active-account",
          label: "Active account",
          value: active,
        });
    }
    for (const [key, label] of [
      ["calls", "Calls today"],
      ["errors", "Errors today"],
      ["input", "Input tokens today"],
      ["output", "Output tokens today"],
      ["cache_read", "Cache read tokens today"],
      ["cache_write", "Cache write tokens today"],
      ["cost", "Cost today (USD)"],
      ["credits", "Credits today"],
    ]) {
      const values = stats.map((account) => number(account[key!]));
      if (values.some((value) => value !== undefined))
        details.push({
          id: `today:${key}`,
          label: label!,
          value: String(values.reduce<number>((sum, value) => sum + (value ?? 0), 0)),
        });
    }
    return {
      status: "available",
      planLabel:
        [...new Set(entries.map((entry) => string(entry.plan)).filter(Boolean))].join(", ") ||
        undefined,
      observedAt: iso(entries[0]?.readAt),
      windows,
      balances,
      details,
    };
  }
  return {
    id: "magpie",
    label: "Magpie",
    providers: ["codex", "claude", "opencode", "omp", "herdr"],
    input: inputSchema,
    async discover(scope) {
      const route = await routing(scope);
      if (!route.origin) return [];
      return [
        {
          key: `gateway-${hash(
            `${route.origin}:${route.providerId ?? route.model ?? "all"}:${route.sessionKey ?? ""}:${route.credential}`,
          )}`,
          label: "Magpie gateway",
          provider: scope.kind === "session" ? scope.provider : undefined,
          input: {
            origin: route.origin,
            credential: route.credential,
            ...(route.providerId ? { providerId: route.providerId } : {}),
            ...(route.model ? { model: route.model } : {}),
            ...(route.routingBasis ? { routingBasis: route.routingBasis } : {}),
          },
        },
      ];
    },
    fetch: (input) => fetchUsage(inputSchema.parse(input)),
  };
}

function maskedNotice(value: unknown): string {
  const text = string(value) ?? "Quota notice";
  return text
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "[account]")
    .replace(/\b(?:sk-|rk-|pk-|mp_|magpie_|Bearer\s|eyJ)[A-Za-z0-9._-]+/g, "[credential]")
    .slice(0, 256);
}
function appendWindow(
  raw: RecordValue,
  account: { identity: string; prefix: string; provider: string },
  output: {
    windows: UsageWindow[];
    balances: UsageBalance[];
    details: UsageDetail[];
    pools: Set<string>;
  },
): void {
  const label = string(raw.name);
  if (!label) return;
  const id = `${account.identity}:${hash(label)}`;
  const title = `${account.prefix} / ${label}`;
  if (raw.text === true) {
    output.details.push({ id, label: title, value: maskedNotice(raw.display) });
    return;
  }
  const used =
    number(raw.used) ??
    (number(raw.remaining) !== undefined ? 100 - number(raw.remaining)! : undefined);
  if (used === undefined) return;
  const pool = string(raw.pool);
  const poolKey = pool ? `${account.provider}:${pool}:${label}` : undefined;
  if (poolKey && output.pools.has(poolKey)) return;
  if (poolKey) output.pools.add(poolKey);
  const pct = Math.max(0, Math.min(100, used));
  output.windows.push({
    id: poolKey ? `pool:${hash(poolKey)}` : id,
    label: title,
    usedPct: pct,
    remainingPct: 100 - pct,
    resetsAt: iso(raw.resetsAt),
    runsOutAt: iso(raw.runsOutAt),
    tone: raw.holds ? "warning" : toneFromUsedPct(pct),
  });
  const unit = string(raw.unit)?.toLowerCase();
  const amount = number(raw.amount);
  const limit = number(raw.limit);
  if (
    unit &&
    ["usd", "credits", "requests", "tokens"].includes(unit) &&
    (amount !== undefined || limit !== undefined)
  )
    output.balances.push({
      id,
      label: title,
      unit: unit as UsageBalance["unit"],
      used: amount,
      limit,
      remaining:
        amount !== undefined && limit !== undefined ? Math.max(0, limit - amount) : undefined,
    });
}
