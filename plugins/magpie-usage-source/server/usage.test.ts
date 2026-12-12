import { expect, test } from "vitest";
import contribute from "../index.server.js";
import { createMagpieUsageSource, safeOrigin } from "./usage.js";

function harness(env: Record<string, string> = { MAGPIE_ADDR: "http://localhost:9999" }) {
  const requests: { url: string; init?: RequestInit }[] = [];
  const files = new Map<string, string>();
  const responses = new Map<string, unknown>([
    ["/", { name: "magpie", version: "1.0", apis: ["/v1/magpie/quotas"] }],
    [
      "/v1/magpie/quotas",
      {
        data: [
          {
            provider: "openai",
            user: "person@example.com",
            plan: "Pro",
            windows: [{ name: "Weekly", used: 25, resetsAt: "2026-12-20T00:00:00Z" }],
          },
        ],
      },
    ],
    ["/v1/magpie/accounts", []],
    ["/v1/models", { data: [{ id: "openai/gpt-test", owned_by: "openai" }] }],
    [
      "/v1/magpie/usage?period=today",
      {
        accounts: [
          {
            provider: "openai",
            calls: 4,
            errors: 1,
            input: 10,
            output: 20,
            cost: 0.2,
          },
        ],
      },
    ],
  ]);
  let rejected = false;
  let offline = false;
  const source = createMagpieUsageSource({
    env: () => env,
    readText: async (path) => {
      const text = files.get(path);
      if (text === undefined) throw new Error("missing");
      return text;
    },
    fetchApi: async (url, init) => {
      requests.push({ url: String(url), init });
      if (offline) throw new Error("Secret token should not leak");
      if (rejected && !(init?.headers as Record<string, string>)?.Authorization)
        return new Response("{}", { status: 401 });
      const parsed = new URL(String(url));
      return new Response(JSON.stringify(responses.get(parsed.pathname + parsed.search) ?? {}));
    },
  });
  return {
    source,
    requests,
    responses,
    files,
    reject() {
      rejected = true;
    },
    offline() {
      offline = true;
    },
  };
}

test("registers a native usage source", () => {
  let source;
  contribute({
    registerUsageSource(value) {
      source = value;
    },
  });
  expect(source).toMatchObject({ id: "magpie", label: "Magpie" });
});

test("normalizes origins without exposing URL credentials or query strings", () => {
  expect(safeOrigin("http://user:secret@localhost:9999/v1?token=secret")).toBe(
    "http://localhost:9999",
  );
  expect(safeOrigin("file:///etc/passwd")).toBeUndefined();
});

test("discovers global and routed session accounts without credentials", async () => {
  const h = harness({
    MAGPIE_ADDR: "http://localhost:9999",
    OPENAI_API_KEY: "sk-secret",
  });
  const global = await h.source.discover({ kind: "global" });
  const session = await h.source.discover({
    kind: "session",
    provider: "codex",
    model: "magpie/openai/gpt-test",
    env: {
      OPENAI_BASE_URL: "http://localhost:9999/v1",
      OPENAI_API_KEY: "sk-session",
    },
  });
  expect(global).toHaveLength(1);
  expect(session).toHaveLength(1);
  expect(JSON.stringify([...global, ...session])).not.toMatch(/sk-secret|sk-session/);
  expect(session[0]!.input).toMatchObject({
    origin: "http://localhost:9999",
    providerId: "openai",
  });
  expect(await h.source.discover({ kind: "session", provider: "codex", env: {} })).toEqual([]);
  expect(h.requests).toHaveLength(0);
});

test("projects quotas and gateway statistics to a native UsageReport", async () => {
  const h = harness();
  const [account] = await h.source.discover({ kind: "global" });
  const report = await h.source.fetch(account!.input);
  expect(report).toMatchObject({
    status: "available",
    windows: [{ usedPct: 25, remainingPct: 75, resetsAt: "2026-12-20T00:00:00.000Z" }],
  });
  expect(JSON.stringify(report)).not.toContain("person@example.com");
  expect(report).toMatchObject({
    details: expect.arrayContaining([
      expect.objectContaining({ label: "Calls today", value: "4" }),
    ]),
  });
});

test("only uses authentication after a rejection and never sends it across redirects", async () => {
  const h = harness({
    MAGPIE_ADDR: "http://localhost:9999",
    MAGPIE_TOKEN: "mp-secret",
  });
  h.reject();
  const [account] = await h.source.discover({ kind: "global" });
  expect(await h.source.fetch(account!.input)).toMatchObject({
    status: "available",
  });
  expect(h.requests[0]!.init).toMatchObject({
    redirect: "error",
    headers: { Accept: "application/json" },
  });
  expect(h.requests[1]!.init).toMatchObject({
    headers: { Authorization: "Bearer mp-secret" },
  });
});

test("does not fabricate usage for non-Magpie, rejected, offline, or empty gateways", async () => {
  const h = harness();
  const [account] = await h.source.discover({ kind: "global" });
  h.responses.set("/", { name: "other", apis: ["/v1/magpie/quotas"] });
  expect(await h.source.fetch(account!.input)).toMatchObject({
    status: "unavailable",
    problem: { kind: "no_quota" },
  });
  h.responses.set("/", { name: "magpie", apis: ["/v1/magpie/quotas"] });
  h.responses.set("/v1/magpie/quotas", []);
  expect(await h.source.fetch(account!.input)).toMatchObject({
    status: "unavailable",
    problem: { kind: "no_quota" },
  });
  h.reject();
  expect(await h.source.fetch(account!.input)).toMatchObject({
    status: "unavailable",
    problem: { kind: "rejected", status: 401 },
  });
  h.offline();
  expect(await h.source.fetch(account!.input)).toMatchObject({
    status: "error",
    error: expect.not.stringContaining("Secret"),
  });
});

test("keeps separate quota pools, ignores disabled accounts, and handles remaining/text windows", async () => {
  const h = harness();
  const [account] = await h.source.discover({ kind: "global" });
  h.responses.set("/v1/magpie/quotas", [
    {
      provider: "openai",
      user: "a",
      windows: [
        {
          name: "Credits",
          remaining: 80,
          amount: 2,
          limit: 10,
          unit: "credits",
        },
        { name: "Notice", text: true, display: "Cooldown" },
      ],
    },
    { provider: "openai", user: "b", windows: [{ name: "Credits", used: 90 }] },
    {
      provider: "openai",
      user: "off",
      windows: [{ name: "Credits", used: 100 }],
    },
  ]);
  h.responses.set("/v1/magpie/accounts", [{ provider: "openai", user: "off", on: false }]);
  const report = await h.source.fetch(account!.input);
  expect(report).toMatchObject({
    status: "available",
    windows: [{ usedPct: 20 }, { usedPct: 90 }],
    balances: [{ used: 2, limit: 10, unit: "credits" }],
  });
  if (report.status === "available")
    expect(new Set(report.windows.map((window) => window.id)).size).toBe(2);
});

test("binds credential handles to their discovered origin", async () => {
  const h = harness({
    MAGPIE_ADDR: "http://localhost:9999",
    MAGPIE_TOKEN: "mp-secret",
  });
  const [account] = await h.source.discover({ kind: "global" });
  expect(
    await h.source.fetch({
      ...(account!.input as object),
      origin: "https://other.example",
    }),
  ).toMatchObject({ status: "unavailable" });
  expect(h.requests).toHaveLength(0);
});

test("discovers gateway configuration and parses Codex TOML with custom homes", async () => {
  const h = harness({ HOME: "/test/home", XDG_CONFIG_HOME: "/test/config" });
  h.files.set("/test/config/magpie/gateway.json", JSON.stringify({ addr: "localhost:9999" }));
  expect(await h.source.discover({ kind: "global" })).toHaveLength(1);
  h.files.set(
    "/test/codex/config.toml",
    'model = "openai/gpt-test"\nmodel_provider = "magpie"\n[model_providers.magpie]\nbase_url = "http://localhost:9999/v1"\nexperimental_bearer_token = "mp-file"\n',
  );
  const [account] = await h.source.discover({
    kind: "session",
    provider: "codex",
    env: { HOME: "/test/home", CODEX_HOME: "/test/codex" },
  });
  expect(account!.input).toMatchObject({
    origin: "http://localhost:9999",
    providerId: "openai",
  });
  expect(JSON.stringify(account)).not.toContain("mp-file");
  h.reject();
  expect(await h.source.fetch(account!.input)).toMatchObject({
    status: "available",
  });
  expect(
    h.requests.some(
      (request) =>
        (request.init?.headers as Record<string, string>)?.Authorization === "Bearer mp-file",
    ),
  ).toBe(true);
  h.files.set(
    "/test/codex/config.toml",
    h.files.get("/test/codex/config.toml")!.replace("mp-file", "mp-rotated"),
  );
  h.requests.length = 0;
  await h.source.fetch(account!.input);
  expect(
    h.requests.some(
      (request) =>
        (request.init?.headers as Record<string, string>)?.Authorization === "Bearer mp-rotated",
    ),
  ).toBe(true);
});

test("honors Claude env overrides and resolves configured model aliases", async () => {
  const h = harness();
  h.files.set(
    "/test/claude/settings.json",
    JSON.stringify({
      model: "sonnet",
      env: {
        ANTHROPIC_BASE_URL: "http://old.local",
        ANTHROPIC_AUTH_TOKEN: "mp-file",
        ANTHROPIC_DEFAULT_SONNET_MODEL: "magpie/openai/gpt-test",
      },
    }),
  );
  const [account] = await h.source.discover({
    kind: "session",
    provider: "claude",
    env: {
      CLAUDE_CONFIG_DIR: "/test/claude",
      ANTHROPIC_BASE_URL: "http://localhost:9999/v1",
      ANTHROPIC_AUTH_TOKEN: "mp-session",
    },
  });
  expect(account!.input).toMatchObject({
    origin: "http://localhost:9999",
    providerId: "openai",
  });
  h.reject();
  await h.source.fetch(account!.input);
  expect(
    h.requests.some(
      (request) =>
        (request.init?.headers as Record<string, string>)?.Authorization === "Bearer mp-session",
    ),
  ).toBe(true);
});

test("deduplicates shared pools and rejects ambiguous dynamic routing groups", async () => {
  const h = harness();
  const [account] = await h.source.discover({ kind: "global" });
  h.responses.set("/v1/magpie/quotas", [
    {
      provider: "openai",
      user: "a",
      windows: [{ name: "Weekly", pool: "same", used: 50 }],
    },
    {
      provider: "openai",
      user: "b",
      windows: [{ name: "Weekly", pool: "same", used: 50 }],
    },
  ]);
  expect(await h.source.fetch(account!.input)).toMatchObject({
    status: "available",
    windows: [expect.objectContaining({ usedPct: 50 })],
  });
  const [session] = await h.source.discover({
    kind: "session",
    provider: "codex",
    model: "magpie/group/automatic",
    env: { OPENAI_BASE_URL: "http://localhost:9999" },
  });
  expect(await h.source.fetch(session!.input)).toMatchObject({
    status: "unavailable",
    problem: {
      kind: "no_quota",
      detail: expect.stringContaining("native session"),
    },
  });
});

test("discovers OpenCode custom provider and fallback config without sharing its token", async () => {
  const h = harness({ HOME: "/test/home" });
  h.files.set(
    "/test/config/config.json",
    JSON.stringify({
      model: "gateway/openai/gpt-test",
      provider: {
        gateway: {
          options: { baseURL: "http://localhost:9999/v1", apiKey: "mp-custom" },
        },
      },
    }),
  );
  const [account] = await h.source.discover({
    kind: "session",
    provider: "opencode",
    env: {
      HOME: "/test/home",
      OPENCODE_CONFIG_DIR: "/test/config",
    },
  });
  expect(account?.input).toMatchObject({
    origin: "http://localhost:9999",
    providerId: "openai",
  });
  expect(JSON.stringify(account)).not.toContain("mp-custom");
  h.reject();
  expect(await h.source.fetch(account!.input)).toMatchObject({
    status: "available",
  });
  expect(
    h.requests.some(
      (request) =>
        (request.init?.headers as Record<string, string>)?.Authorization === "Bearer mp-custom",
    ),
  ).toBe(true);
});

test("projects case-insensitive providers, active accounts, and invalid timestamps", async () => {
  const h = harness();
  h.responses.set("/v1/magpie/quotas", [
    {
      provider: "OpenAI",
      user: "person@example.com",
      lastServedAt: "2026-12-12T00:00:00Z",
      readAt: 1e30,
      windows: [{ name: "Weekly", used: 25, resetsAt: 1e30 }],
    },
  ]);
  const [account] = await h.source.discover({
    kind: "session",
    provider: "codex",
    model: "magpie/OPENAI/gpt-test",
    env: { MAGPIE_ADDR: "http://localhost:9999" },
  });
  const report = await h.source.fetch(account!.input);
  expect(report).toMatchObject({
    status: "available",
    windows: [{ usedPct: 25, resetsAt: undefined }],
    details: expect.arrayContaining([
      expect.objectContaining({ label: "Active account", value: "p***" }),
    ]),
  });
  expect(JSON.stringify(report)).not.toContain("person@example.com");
});

test("reads OMP YAML and Magpie applied configuration without inventing a live group route", async () => {
  const h = harness({ HOME: "/test/home" });
  h.files.set("/test/home/.config/magpie/gateway.json", JSON.stringify({ addr: "localhost:9999" }));
  h.files.set("/test/home/.omp/agent/config.yml", 'models:\n  default: "magpie/openai/gpt-test"\n');
  const [omp] = await h.source.discover({
    kind: "session",
    provider: "omp",
    env: { HOME: "/test/home" },
  });
  expect(omp?.input).toMatchObject({
    origin: "http://localhost:9999",
    providerId: "openai",
  });
  h.files.set(
    "/test/home/.config/magpie/applied.json",
    JSON.stringify({ codex: { fields: { model: "magpie/group/automatic" } } }),
  );
  h.files.set(
    "/test/home/.config/magpie/providers.json",
    JSON.stringify({
      groups: [
        {
          id: "automatic",
          members: ["openai/gpt-test", { model: "openai/other" }],
        },
      ],
    }),
  );
  const [account] = await h.source.discover({
    kind: "session",
    provider: "codex",
    env: { HOME: "/test/home" },
  });
  expect(account?.input).toMatchObject({
    providerId: "openai",
    routingBasis: "configured-group",
  });
  expect(await h.source.fetch(account!.input)).toMatchObject({
    status: "available",
    details: expect.arrayContaining([
      expect.objectContaining({
        label: "Routing",
        value: expect.stringContaining("live session route is unavailable"),
      }),
    ]),
  });
  h.files.set(
    "/test/home/.config/magpie/providers.json",
    JSON.stringify({
      groups: [{ id: "automatic", members: ["openai/gpt-test", "anthropic/other"] }],
    }),
  );
  const [ambiguous] = await h.source.discover({
    kind: "session",
    provider: "codex",
    env: { HOME: "/test/home" },
  });
  expect(await h.source.fetch(ambiguous!.input)).toMatchObject({
    status: "unavailable",
  });
});

test("does not send a rotated file credential to the old configured origin", async () => {
  const h = harness();
  h.files.set(
    "/test/codex/config.toml",
    'model = "openai/gpt-test"\nmodel_provider = "magpie"\n[model_providers.magpie]\nbase_url = "http://localhost:9999/v1"\nexperimental_bearer_token = "mp-original"\n',
  );
  const [account] = await h.source.discover({
    kind: "session",
    provider: "codex",
    env: { CODEX_HOME: "/test/codex" },
  });
  h.files.set(
    "/test/codex/config.toml",
    h.files
      .get("/test/codex/config.toml")!
      .replace("localhost:9999", "different.example")
      .replace("mp-original", "mp-other-origin"),
  );
  h.reject();
  expect(await h.source.fetch(account!.input)).toMatchObject({
    status: "unavailable",
  });
  expect(
    h.requests.every(
      (request) => !(request.init?.headers as Record<string, string>)?.Authorization,
    ),
  ).toBe(true);
});

test("does not borrow a replacement global gateway credential for an old handle", async () => {
  const env = {
    MAGPIE_ADDR: "http://localhost:9999",
    MAGPIE_TOKEN: "mp-original",
  };
  const h = harness(env);
  const [account] = await h.source.discover({ kind: "global" });
  env.MAGPIE_ADDR = "http://other.example";
  env.MAGPIE_TOKEN = "mp-other-origin";
  h.reject();
  expect(await h.source.fetch(account!.input)).toMatchObject({
    status: "unavailable",
  });
  expect(
    h.requests.every(
      (request) => !(request.init?.headers as Record<string, string>)?.Authorization,
    ),
  ).toBe(true);
});

test("quota window IDs remain stable when the gateway reorders windows", async () => {
  const h = harness();
  const [account] = await h.source.discover({ kind: "global" });
  const windows = [
    { name: "Weekly", used: 20 },
    { name: "Daily", used: 10 },
  ];
  h.responses.set("/v1/magpie/quotas", [{ provider: "openai", user: "account", windows }]);
  const first = await h.source.fetch(account!.input);
  h.responses.set("/v1/magpie/quotas", [
    { provider: "openai", user: "account", windows: windows.toReversed() },
  ]);
  const second = await h.source.fetch(account!.input);
  if (first.status !== "available" || second.status !== "available")
    throw new Error("Missing quota");
  const ids = (report: typeof first) =>
    Object.fromEntries(report.windows.map((window) => [window.label, window.id]));
  expect(ids(second)).toEqual(ids(first));
});
