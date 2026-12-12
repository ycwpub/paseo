import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { createMagpieUsageSource } from "./usage.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

async function gateway() {
  const home = await mkdtemp(join(tmpdir(), "magpie-http-"));
  const requests: { path: string; auth: string | undefined }[] = [];
  let redirect = false;
  let routedModel = "openai/gpt-test";
  let routedStatus = 200;
  let routeHttpStatus = 200;
  let noRoute = false;
  const server = createServer((request, response) => {
    requests.push({
      path: request.url ?? "/",
      auth: request.headers.authorization,
    });
    if (redirect) {
      response.writeHead(302, { Location: "/sink" });
      response.end();
      return;
    }
    response.setHeader("Content-Type", "application/json");
    if (request.headers.authorization !== "Bearer mp-local-simulator") {
      response.writeHead(401);
      response.end("{}");
      return;
    }
    if (request.url?.startsWith("/v1/magpie/route?session=")) {
      response.statusCode = routeHttpStatus;
      response.end(
        JSON.stringify({
          route: noRoute
            ? null
            : {
                model: routedModel,
                status: routedStatus,
                tries: [{ model: routedModel, status: routedStatus }],
              },
        }),
      );
      return;
    }
    const body: Record<string, unknown> = {
      "/": { name: "magpie", apis: ["/v1/magpie/quotas"] },
      "/v1/magpie/quotas": {
        data: [
          {
            provider: "anthropic",
            user: "other@example.com",
            windows: [{ name: "Weekly", used: 75 }],
          },
          {
            provider: "openai",
            user: "local@example.com",
            plan: "Pro",
            windows: [{ name: "Weekly", used: 35, resetsAt: "2026-12-20T00:00:00Z" }],
          },
        ],
      },
      "/v1/magpie/accounts": [],
      "/v1/models": { data: [{ id: "openai/gpt-test", owned_by: "openai" }] },
      "/v1/magpie/usage?period=today": {
        accounts: [{ provider: "openai", calls: 2 }],
      },
    };
    response.end(JSON.stringify(body[request.url ?? "/"] ?? {}));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing simulator port");
  const origin = `http://127.0.0.1:${address.port}`;
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  });
  return {
    home,
    origin,
    requests,
    route(model: string, status = 200) {
      routedModel = model;
      routedStatus = status;
    },
    missingRoute(status: number) {
      routeHttpStatus = status;
      noRoute = true;
    },
    redirect() {
      redirect = true;
    },
  };
}

test("uses real HTTP and on-disk Codex configuration, not an installed engine", async () => {
  const g = await gateway();
  await mkdir(join(g.home, ".codex"), { recursive: true });
  await writeFile(
    join(g.home, ".codex", "config.toml"),
    `model = "openai/gpt-test"\nmodel_provider = "magpie"\n[model_providers.magpie]\nbase_url = "${g.origin}/v1"\nexperimental_bearer_token = "mp-local-simulator"\n`,
  );
  const source = createMagpieUsageSource();
  const [account] = await source.discover({
    kind: "session",
    provider: "codex",
    env: { HOME: g.home },
  });
  expect(account).toBeDefined();
  const report = await source.fetch(account!.input);
  expect(report).toMatchObject({
    status: "available",
    windows: [{ usedPct: 35, remainingPct: 65 }],
    details: expect.arrayContaining([
      expect.objectContaining({ label: "Calls today", value: "2" }),
    ]),
  });
  expect(g.requests[0]).toEqual({ path: "/", auth: undefined });
  expect(g.requests[1]).toEqual({
    path: "/",
    auth: "Bearer mp-local-simulator",
  });
  expect(new Set(g.requests.map((request) => request.path)).size).toBe(5);
  expect(JSON.stringify([account, report])).not.toMatch(/mp-local-simulator|local@example.com/);
});

test("real HTTP redirect fails closed before sending a credential to its target", async () => {
  const g = await gateway();
  g.redirect();
  const source = createMagpieUsageSource({
    env: () => ({ MAGPIE_ADDR: g.origin, MAGPIE_TOKEN: "mp-local-simulator" }),
  });
  const [account] = await source.discover({ kind: "global" });
  expect(await source.fetch(account!.input)).toMatchObject({ status: "error" });
  expect(g.requests).toEqual([{ path: "/", auth: undefined }]);
});

test("refreshes live group routes, URL-encodes session IDs and isolates account keys", async () => {
  const g = await gateway();
  const source = createMagpieUsageSource();
  const scope = {
    kind: "session" as const,
    provider: "codex",
    model: "group/fast",
    env: {
      HOME: g.home,
      MAGPIE_ADDR: g.origin,
      MAGPIE_TOKEN: "mp-local-simulator",
      MAGPIE_SESSION_ID: "native /?一",
    },
  };
  const [a] = await source.discover(scope);
  const [b] = await source.discover({
    ...scope,
    env: { ...scope.env, MAGPIE_SESSION_ID: "native-two" },
  });
  expect(a!.key).not.toBe(b!.key);
  expect(await source.fetch(a!.input)).toMatchObject({
    status: "available",
    windows: [{ usedPct: 35 }],
  });
  g.route("anthropic/claude-test");
  expect(await source.fetch(a!.input)).toMatchObject({
    status: "available",
    windows: [{ usedPct: 75 }],
    details: expect.arrayContaining([
      expect.objectContaining({
        id: "routing",
        value: expect.stringContaining("anthropic/claude-test"),
      }),
    ]),
  });
  expect(
    g.requests.some(
      (r) =>
        r.path === `/v1/magpie/route?session=${encodeURIComponent(scope.env.MAGPIE_SESSION_ID)}`,
    ),
  ).toBe(true);
  g.route("openai/gpt-test", 429);
  expect(await source.fetch(a!.input)).toMatchObject({
    status: "available",
    details: expect.arrayContaining([
      expect.objectContaining({
        id: "routing",
        tone: "warning",
        value: expect.stringContaining("429"),
      }),
    ]),
  });
  expect(JSON.stringify(a)).not.toContain("mp-local-simulator");
});

test("does not borrow a global session ID or invent an ambiguous group owner", async () => {
  const g = await gateway();
  const source = createMagpieUsageSource({ env: () => ({ MAGPIE_SESSION_ID: "global-other" }) });
  const [a] = await source.discover({
    kind: "session",
    provider: "codex",
    model: "group/mixed",
    env: { HOME: g.home, MAGPIE_ADDR: g.origin, MAGPIE_TOKEN: "mp-local-simulator" },
  });
  expect(await source.fetch(a!.input)).toMatchObject({ status: "unavailable" });
  expect(g.requests.some((r) => r.path.startsWith("/v1/magpie/route"))).toBe(false);
});

test.each([200, 404, 503, 429])(
  "real HTTP route %s with no concrete owner never guesses a group provider",
  async (status) => {
    const g = await gateway();
    g.missingRoute(status);
    const source = createMagpieUsageSource();
    const [account] = await source.discover({
      kind: "session",
      provider: "codex",
      model: "group/mixed",
      env: {
        HOME: g.home,
        MAGPIE_ADDR: g.origin,
        MAGPIE_TOKEN: "mp-local-simulator",
        MAGPIE_SESSION_ID: "native",
      },
    });
    expect(await source.fetch(account!.input)).toMatchObject({ status: "unavailable" });
    expect(g.requests.some((r) => r.path.startsWith("/v1/magpie/route?session="))).toBe(true);
  },
);

test("real HTTP route 429 retains explicit provider fallback and warns instead of claiming a live route", async () => {
  const g = await gateway();
  g.missingRoute(429);
  const source = createMagpieUsageSource();
  const [account] = await source.discover({
    kind: "session",
    provider: "codex",
    model: "openai/gpt-test",
    env: {
      HOME: g.home,
      MAGPIE_ADDR: g.origin,
      MAGPIE_TOKEN: "mp-local-simulator",
      MAGPIE_SESSION_ID: "native",
    },
  });
  expect(await source.fetch(account!.input)).toMatchObject({
    status: "available",
    windows: [{ usedPct: 35 }],
    details: expect.arrayContaining([
      expect.objectContaining({
        id: "routing",
        tone: "warning",
        value: expect.stringContaining("not live"),
      }),
    ]),
  });
});

test("uses an explicitly supplied nativeSessionId without substituting a Paseo UUID", async () => {
  const g = await gateway();
  const source = createMagpieUsageSource();
  const scope = {
    kind: "session" as const,
    provider: "codex",
    model: "group/mixed",
    nativeSessionId: "upstream-native",
    env: { HOME: g.home, MAGPIE_ADDR: g.origin, MAGPIE_TOKEN: "mp-local-simulator" },
  };
  const [account] = await source.discover(scope);
  expect(await source.fetch(account!.input)).toMatchObject({
    status: "available",
    windows: [{ usedPct: 35 }],
  });
  expect(g.requests.some((r) => r.path === "/v1/magpie/route?session=upstream-native")).toBe(true);
});
