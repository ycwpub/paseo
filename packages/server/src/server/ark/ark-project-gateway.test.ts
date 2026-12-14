import { afterEach, expect, test, vi } from "vitest";
import { ArkProjectGateway } from "./ark-project-gateway.js";
import { ProjectEgressProxyServer } from "../project-call-permissions/project-egress-proxy-server.js";
import { ProjectEgressProxyCredentials } from "../project-call-permissions/project-egress-proxy-credentials.js";
import { ProjectCallAuthorizer } from "../project-call-permissions/project-call-authorizer.js";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { arkLaunchCommand, ARK_AGENT_MARKER, ARK_CONNECTION_MARKER } from "./ark-launch-command.js";
import { acquireArkManagedTransport } from "./ark-managed-transport.js";
import { request as httpRequest } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { inspectMacSeatbeltCapability } from "../project-call-permissions/mac-seatbelt-capability.js";
import {
  resolveMacSeatbeltProcess,
  createMacSeatbeltProfile,
} from "../../utils/mac-seatbelt-process.js";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { writeProjectConfigForProject } from "../project/project-config-storage.js";

const connection: ArkConnection = {
  id: "ark-example",
  endpoint: "ep-fixed",
  api_key: "ARK_TEST_KEY",
  base_url: "https://example.com/v3",
  wire_api: "responses",
  agents: ["codex"],
  addTerminal: false,
};
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(cleanups.splice(0).map((close) => close()));
});
async function setup(
  options: { credential?: ConstructorParameters<typeof ArkProjectGateway>[0]["credential"] } = {},
) {
  let enabled = true;
  const authorize = vi.fn(async () => ({ allowed: true })) as unknown as ReturnType<
    typeof vi.fn<ProjectCallAuthorizer["authorize"]>
  >;
  const upstream = vi.fn<typeof fetch>(
    async () => new Response(JSON.stringify({ id: "ok", output: [], model: "ep-fixed" })),
  );
  const gateway = new ArkProjectGateway({
    enabled: () => enabled,
    authorize,
    fetchImplementation: upstream,
    ...options,
  });
  const server = new ProjectEgressProxyServer({
    authorizer: { authorize } as unknown as ProjectCallAuthorizer,
    credentials: new ProjectEgressProxyCredentials(),
    arkGateway: gateway,
    isEnforcementEnabled: () => enabled,
  });
  const { port } = await server.start();
  cleanups.push(() => server.stop());
  const lease = gateway.issue({
    connection,
    agent: "codex",
    workspaceId: "workspace-a",
    agentId: "agent-a",
    port,
    apiKey: "upstream-secret",
  });
  const post = (url = `${lease.baseUrl}/responses`, token = lease.token) =>
    fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "attacker-model", input: "hello" }),
    });
  return {
    gateway,
    server,
    port,
    lease,
    post,
    authorize,
    upstream,
    disable: () => {
      enabled = false;
    },
  };
}
test("Ark shares the existing Project listener and authorizes every fixed upstream request", async () => {
  const { lease, post, authorize, upstream, port } = await setup();
  expect(new URL(lease.baseUrl).port).toBe(String(port));
  for (let i = 0; i < 2; i++) expect((await post()).status).toBe(200);
  expect(authorize).toHaveBeenCalledTimes(2);
  expect(authorize).toHaveBeenCalledWith(
    expect.objectContaining({
      workspaceId: "workspace-a",
      agentId: "agent-a",
      source: "ark_model",
      request: { kind: "http", method: "POST", url: "https://example.com/v3/responses" },
    }),
  );
  expect(upstream.mock.calls[0]?.[1]).toMatchObject({ redirect: "manual" });
  expect(JSON.parse(upstream.mock.calls[0]?.[1]?.body as string).model).toBe("ep-fixed");
  expect(JSON.stringify(authorize.mock.calls)).not.toContain("upstream-secret");
});
test("strict leases pin the selected local model and reject another model or Agent", async () => {
  const { gateway, port, upstream } = await setup();
  const models: ArkConnection = {
    ...connection,
    models: {
      first: { endpoint: "ep-first" },
      second: { endpoint: "ep-SECOND", agents: ["codex"] },
    },
    defaultModelId: "first",
  };
  const lease = gateway.issue({
    connection: models,
    modelId: "second",
    agent: "codex",
    workspaceId: "workspace-a",
    port,
    apiKey: "secret",
  });
  const managed = await acquireArkManagedTransport(lease.env, models.id, "codex", ["second"]);
  expect(managed.connection.endpoint).toBe("ep-SECOND");
  await expect(
    acquireArkManagedTransport(lease.env, models.id, "codex", ["first"]),
  ).rejects.toThrow("does not match");
  await expect(
    acquireArkManagedTransport(lease.env, models.id, "claude", ["second"]),
  ).rejects.toThrow("does not match");
  await expect(
    acquireArkManagedTransport({ ...lease.env, PASEO_ARK_MODEL_ID: "first" }, models.id, "codex"),
  ).rejects.toThrow("does not match");
  expect(
    (
      await fetch(`${managed.baseUrl}/responses`, {
        method: "POST",
        headers: { authorization: `Bearer ${managed.token}` },
        body: JSON.stringify({ model: "first", input: "hi" }),
      })
    ).status,
  ).toBe(200);
  expect(JSON.parse(upstream.mock.calls[0]![1]!.body as string).model).toBe("ep-SECOND");
  await managed.close();
});
test("strict Claude lease accepts its prepared endpoint but still pins the canonical model", async () => {
  const { gateway, port, upstream } = await setup();
  const models: ArkConnection = {
    ...connection,
    agents: ["claude", "codex"],
    models: {
      first: { endpoint: "ep-SECOND" },
      "ep-SECOND": { endpoint: "ep-OTHER" },
      third: { endpoint: "ep-THIRD" },
    },
    defaultModelId: "first",
  };
  const lease = gateway.issue({
    connection: models,
    modelId: "first",
    agent: "claude",
    workspaceId: "workspace-a",
    port,
    apiKey: "secret",
  });
  const env = { ...lease.env, PASEO_ARK_MODEL_ID: "first" };
  const managed = await acquireArkManagedTransport(env, models.id, "claude", ["ep-SECOND"]);
  expect(managed).toMatchObject({ modelId: "first", connection: { endpoint: "ep-SECOND" } });
  for (const modelIds of [["ep-OTHER"], ["third"], ["missing"]]) {
    await expect(acquireArkManagedTransport(env, models.id, "claude", modelIds)).rejects.toThrow(
      "does not match",
    );
  }
  for (const canonicalModelId of ["ep-SECOND", "third", "missing"]) {
    await expect(
      acquireArkManagedTransport(
        { ...env, PASEO_ARK_MODEL_ID: canonicalModelId },
        models.id,
        "claude",
        ["ep-SECOND"],
      ),
    ).rejects.toThrow("does not match");
  }
  await expect(
    acquireArkManagedTransport(lease.env, models.id, "claude", ["ep-SECOND"]),
  ).rejects.toThrow("does not match");
  await expect(acquireArkManagedTransport(env, models.id, "codex", ["first"])).rejects.toThrow(
    "does not match",
  );
  expect(upstream).not.toHaveBeenCalled();
  await managed.close();
});

test("disabled empty provider reports no models without issuing a lease", async () => {
  const credential = vi.fn(async () => ({ value: "secret", status: "found" as const }));
  const { gateway } = await setup({ credential });
  const config = MutableDaemonConfigSchema.parse({
    mcp: { injectIntoAgents: false },
    arkConnections: { [connection.id]: { ...connection, models: {} } },
    providers: {
      "ark-example-codex": {
        enabled: false,
        env: { [ARK_CONNECTION_MARKER]: connection.id, [ARK_AGENT_MARKER]: "codex" },
      },
    },
  });
  await expect(
    gateway.prepareProvider({
      home: "/tmp/fixture",
      config,
      providerId: "ark-example-codex",
      networkEnv: {},
    }),
  ).rejects.toThrow("no models");
  expect(credential).not.toHaveBeenCalled();
});

test("Project authorizer denial means zero upstream calls, with sanitized errors", async () => {
  const { post, authorize, upstream } = await setup();
  authorize.mockRejectedValue(new Error("Denied upstream-secret"));
  const response = await post();
  expect(response.status).toBe(502);
  expect(await response.text()).not.toContain("upstream-secret");
  expect(upstream).not.toHaveBeenCalled();
});
test("local authentication, paths and workspace revocation fail closed", async () => {
  const { gateway, lease, post, upstream } = await setup();
  expect((await post(undefined, "wrong")).status).toBe(403);
  expect((await post(`${lease.baseUrl}/unknown`)).status).toBe(404);
  gateway.revokeWorkspace("workspace-other");
  expect((await post()).status).toBe(200);
  gateway.revokeWorkspace("workspace-a");
  expect((await post()).status).toBe(403);
  expect(upstream).toHaveBeenCalledOnce();
});
test("policy disable and daemon stop revoke leases", async () => {
  const { disable, post, server, upstream } = await setup();
  disable();
  expect((await post()).status).toBe(403);
  expect(upstream).not.toHaveBeenCalled();
  await server.stop();
});
test("revocation cancels an in-flight upstream", async () => {
  const { gateway, lease, post, upstream } = await setup();
  let signal: AbortSignal | undefined;
  upstream.mockImplementation(async (_url, init) => {
    signal = init?.signal as AbortSignal;
    await new Promise((_resolve, reject) =>
      signal!.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
    );
    return new Response();
  });
  const response = post();
  await vi.waitFor(() => expect(signal).toBeDefined());
  lease.revoke();
  expect(signal!.aborted).toBe(true);
  expect((await response).status).toBe(504);
  gateway.close();
});
test("lease control authenticates its saved snapshot and launcher release revokes it", async () => {
  const { lease, post } = await setup();
  const managed = await acquireArkManagedTransport(lease.env, connection.id, "codex");
  expect(managed.connection.endpoint).toBe("ep-fixed");
  await expect(acquireArkManagedTransport(lease.env, "ark-other", "codex")).rejects.toThrow(
    "does not match",
  );
  await managed.close();
  expect((await post()).status).toBe(403);
});
test("lease cannot be used through another port or a foreign absolute request target", async () => {
  const { lease, gateway, port, upstream } = await setup();
  const other = new ProjectEgressProxyServer({
    authorizer: { authorize: vi.fn() } as unknown as ProjectCallAuthorizer,
    credentials: new ProjectEgressProxyCredentials(),
    arkGateway: gateway,
  });
  const otherPort = (await other.start()).port;
  cleanups.push(() => other.stop());
  const url = new URL(lease.baseUrl);
  expect(
    (
      await fetch(`http://127.0.0.1:${otherPort}${url.pathname}/models`, {
        headers: { authorization: `Bearer ${lease.token}` },
      })
    ).status,
  ).toBe(403);
  const status = await new Promise<number>((resolve, reject) => {
    const request = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        path: `http://evil.example${url.pathname}/models`,
        headers: { authorization: `Bearer ${lease.token}` },
      },
      (proxyResponse) => {
        proxyResponse.resume();
        resolve(proxyResponse.statusCode!);
      },
    );
    request.on("error", reject);
    request.end();
  });
  expect(status).toBe(403);
  expect(upstream).not.toHaveBeenCalled();
});
test("leases have a bounded lifetime and count", async () => {
  const { gateway, port, post } = await setup();
  for (let index = 1; index < 128; index++)
    gateway.issue({
      connection,
      agent: "codex",
      workspaceId: "workspace-a",
      port,
      apiKey: "secret",
    });
  expect(() =>
    gateway.issue({
      connection,
      agent: "codex",
      workspaceId: "workspace-a",
      port,
      apiKey: "secret",
    }),
  ).toThrow("limit");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 60 * 60 * 1000 + 1);
  expect((await post()).status).toBe(403);
});
test("lease cancellation bounds concurrent work", async () => {
  const { lease, post, upstream } = await setup();
  const signals: AbortSignal[] = [];
  upstream.mockImplementation(async (_url, init) => {
    const signal = init!.signal as AbortSignal;
    signals.push(signal);
    await new Promise((_resolve, reject) =>
      signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
    );
    return new Response();
  });
  const requests = Array.from({ length: 4 }, () => post());
  await vi.waitFor(() => expect(signals).toHaveLength(4));
  expect((await post()).status).toBe(429);
  lease.revoke();
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  await Promise.all(requests);
});
test("daemon preparation resolves fresh saved bindings only in strict mode, not caller URLs", async () => {
  const credential = vi.fn(async () => ({ value: "daemon-secret", status: "found" as const }));
  const { port, gateway: preparing } = await setup({ credential });
  const home = "/tmp/ark-fixture",
    command = arkLaunchCommand(home, connection.id, "codex");
  const config = MutableDaemonConfigSchema.parse({
    mcp: { injectIntoAgents: false },
    providers: {
      "ark-example-codex": {
        command,
        env: { [ARK_CONNECTION_MARKER]: connection.id, [ARK_AGENT_MARKER]: "codex" },
      },
    },
    arkConnections: { [connection.id]: connection },
    terminalProfiles: [
      {
        id: "ark-terminal",
        name: "Ark",
        command: command[0],
        args: command.slice(1),
        arkConnectionId: connection.id,
      },
    ],
  });
  const input = {
    home,
    config,
    providerId: "ark-example-codex",
    workspaceId: "workspace-a",
    networkEnv: { PASEO_PROJECT_NETWORK_ISOLATION: "1", PASEO_PROJECT_PROXY_PORT: String(port) },
  };
  expect(await preparing.prepareProvider({ ...input, networkEnv: {} })).toEqual({
    PASEO_ARK_MODEL_ID: "ep-fixed",
    PASEO_ARK_AGENT_MODEL: JSON.stringify({ modelId: "ep-fixed", endpoint: "ep-fixed" }),
  });
  expect(
    await preparing.prepareTerminal({ ...input, command: "/bin/bash", args: [] }),
  ).toBeUndefined();
  expect(credential).not.toHaveBeenCalled();
  const env = await preparing.prepareProvider(input);
  expect(env?.PASEO_ARK_PROJECT_PORT).toBe(String(port));
  expect(JSON.stringify(env)).not.toContain("daemon-secret");
  expect(
    await preparing.prepareTerminal({ ...input, command: command[0], args: command.slice(1) }),
  ).toHaveProperty("PASEO_ARK_PROJECT_TOKEN");
  config.arkConnections[connection.id] = { ...connection, endpoint: "ep-new" };
  const freshEnv = await preparing.prepareProvider(input);
  // Snapshot is fixed at issue, even when the store changes again.
  config.arkConnections[connection.id] = { ...connection, endpoint: "ep-later" };
  expect(
    (await acquireArkManagedTransport(freshEnv!, connection.id, "codex")).connection.endpoint,
  ).toBe("ep-new");
  expect((await acquireArkManagedTransport(env!, connection.id, "codex")).connection.endpoint).toBe(
    "ep-fixed",
  );
  config.providers["ark-example-codex"]!.command = ["/bin/other"];
  await expect(preparing.prepareProvider(input)).rejects.toThrow("binding changed");
});
test("preparation selects legacy provider and terminal models without changing saved commands", async () => {
  const credential = vi.fn(async () => ({ value: "secret", status: "found" as const }));
  const { port, gateway } = await setup({ credential });
  const home = "/tmp/ark-fixture",
    oldId = "ark-z-old",
    providerId = `${oldId}-codex`;
  const command = arkLaunchCommand(home, oldId, "codex");
  const config = MutableDaemonConfigSchema.parse({
    mcp: { injectIntoAgents: false },
    arkConnections: {
      [connection.id]: {
        ...connection,
        models: { local: { endpoint: "ep-first" } },
        defaultModelId: "local",
      },
      [oldId]: {
        ...connection,
        id: oldId,
        models: { local: { endpoint: "ep-SECOND" } },
        defaultModelId: "local",
      },
    },
    providers: {
      [providerId]: {
        command,
        models: [{ id: "local", isDefault: true }],
        env: { [ARK_CONNECTION_MARKER]: oldId, [ARK_AGENT_MARKER]: "codex" },
      },
    },
    terminalProfiles: [
      {
        id: "old-terminal",
        name: "Old",
        command: command[0],
        args: command.slice(1),
        arkConnectionId: oldId,
      },
    ],
  });
  const input = {
    home,
    config,
    providerId,
    modelId: "local",
    workspaceId: "workspace-a",
    networkEnv: {},
  };
  const localEnv = await gateway.prepareProvider(input);
  expect(localEnv).toEqual({
    PASEO_ARK_MODEL_ID: "local~ep-SECOND",
    PASEO_ARK_AGENT_MODEL: JSON.stringify({
      modelId: "local~ep-SECOND",
      endpoint: "ep-SECOND",
      requestedModelId: "local",
    }),
  });
  expect(credential).not.toHaveBeenCalled();
  const strict = {
    ...input,
    networkEnv: { PASEO_PROJECT_NETWORK_ISOLATION: "1", PASEO_PROJECT_PROXY_PORT: String(port) },
  };
  const env = await gateway.prepareProvider(strict);
  expect(
    (await acquireArkManagedTransport(env!, oldId, "codex", ["local"])).connection.endpoint,
  ).toBe("ep-SECOND");
  const terminalEnv = await gateway.prepareTerminal({
    ...strict,
    command: command[0],
    args: [...command.slice(1), "-c", 'model="local"'],
  });
  expect(terminalEnv).toHaveProperty("PASEO_ARK_MODEL_ID", "local~ep-SECOND");
  expect(
    (await acquireArkManagedTransport(terminalEnv!, oldId, "codex", ["local"])).connection.endpoint,
  ).toBe("ep-SECOND");
  await expect(
    gateway.prepareTerminal({
      ...strict,
      command: command[0],
      args: [...command.slice(1), "--model", "local", "-m", "missing"],
    }),
  ).rejects.toThrow("model");
  expect(config.providers[providerId]!.command).toEqual(command);
  expect(config.terminalProfiles![0]!.args).toEqual(command.slice(1));
});

test("client disconnect cancels upstream work", async () => {
  const { lease, upstream } = await setup();
  let signal: AbortSignal | undefined;
  upstream.mockImplementation(async (_url, init) => {
    signal = init!.signal as AbortSignal;
    await new Promise((_resolve, reject) =>
      signal!.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
    );
    return new Response();
  });
  const request = httpRequest(`${lease.baseUrl}/responses`, {
    method: "POST",
    headers: { authorization: `Bearer ${lease.token}` },
  });
  request.on("error", () => {});
  request.end(JSON.stringify({ input: "hello" }));
  await vi.waitFor(() => expect(signal).toBeDefined());
  request.destroy();
  await vi.waitFor(() => expect(signal!.aborted).toBe(true));
});
test("real macOS strict sandbox reaches Ark on the Project port but cannot bind a listener", async (context) => {
  const capability = await inspectMacSeatbeltCapability();
  if (!capability.available) {
    context.skip();
    return;
  }
  const { port, lease, upstream } = await setup();
  const script = `
    const http = require("node:http"), net = require("node:net");
    let deniedBind = false;
    const listener = net.createServer();
    listener.on("error", error => { if (error.code !== "EPERM") process.exit(2); deniedBind = true; });
    listener.listen(0, "127.0.0.1", () => process.exit(3));
    const request = http.request(process.env.ARK_URL, { method: "POST", headers: { authorization: "Bearer " + process.env.ARK_TOKEN } }, response => {
      let body = ""; response.on("data", chunk => body += chunk); response.on("end", () => {
        if (response.statusCode !== 200 || JSON.parse(body).id !== "ok" || !deniedBind) process.exit(4);
        process.stdout.write("strict-ark-ok");
      });
    });
    request.on("error", () => process.exit(5)); request.end(JSON.stringify({ input: "hello" }));
  `;
  const wrapped = resolveMacSeatbeltProcess({
    command: process.execPath,
    args: ["-e", script],
    env: {
      PATH: "/usr/bin:/bin",
      PASEO_PROJECT_NETWORK_ISOLATION: "1",
      PASEO_PROJECT_PROXY_PORT: String(port),
      PASEO_PROJECT_PROXY_TOKEN: "abcdefghijklmnop",
      ARK_URL: `${lease.baseUrl}/responses`,
      ARK_TOKEN: lease.token,
    },
  });
  expect(wrapped.args[1]).toBe(createMacSeatbeltProfile(port));
  const { stdout } = await promisify(execFile)(wrapped.command, wrapped.args, {
    env: wrapped.env,
    timeout: 5000,
  });
  expect(stdout).toBe("strict-ark-ok");
  expect(upstream).toHaveBeenCalledOnce();
}, 10000);
test("real Project policy denial prevents any Ark upstream and ordinary proxy traffic stays isolated", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "ark-project-policy-"));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  const project = { projectId: "project-a", rootPath: null };
  expect(
    (
      await writeProjectConfigForProject({
        paseoHome: home,
        project,
        config: {
          project: {
            permissions: {
              externalProxy: {
                enabled: true,
                rules: [
                  {
                    id: "deny-ark",
                    action: "deny",
                    hosts: [{ type: "exact", value: "example.com" }],
                  },
                ],
              },
            },
          },
        },
        expectedRevision: null,
      })
    ).ok,
  ).toBe(true);
  const audit = vi.fn(async () => {});
  const authorizer = new ProjectCallAuthorizer({
    paseoHome: home,
    workspaceRegistry: { get: async () => ({ projectId: "project-a" }) },
    projectRegistry: { get: async () => project },
    isExternalProxyEnabled: () => true,
    getGlobalExternalProxyPolicy: () => ({ enabled: true, rules: [] }),
    auditStore: { append: audit },
  });
  const upstream = vi.fn<typeof fetch>(async () => new Response("must not happen"));
  const gateway = new ArkProjectGateway({
    enabled: () => true,
    authorize: authorizer.authorize.bind(authorizer),
    fetchImplementation: upstream,
  });
  const credentials = new ProjectEgressProxyCredentials();
  const server = new ProjectEgressProxyServer({
    authorizer,
    credentials,
    arkGateway: gateway,
    fetchImplementation: upstream,
    isEnforcementEnabled: () => true,
  });
  const { port } = await server.start();
  cleanups.push(() => server.stop());
  const lease = gateway.issue({
    connection,
    agent: "codex",
    workspaceId: "workspace-a",
    agentId: "agent-a",
    port,
    apiKey: "upstream-secret",
  });
  const response = await fetch(`${lease.baseUrl}/responses`, {
    method: "POST",
    headers: { authorization: `Bearer ${lease.token}` },
    body: JSON.stringify({ input: "hello" }),
  });
  expect(response.status).toBe(502);
  expect(upstream).not.toHaveBeenCalled();
  expect(audit).toHaveBeenCalledWith(
    expect.objectContaining({
      workspaceId: "workspace-a",
      agentId: "agent-a",
      decision: expect.objectContaining({ allowed: false, deniedLayer: "project_external_proxy" }),
    }),
  );
  expect(JSON.stringify(audit.mock.calls)).not.toContain("upstream-secret");
  const token = credentials.issue({ workspaceId: "workspace-a", source: "terminal_process" }).token;
  const normalStatus = await new Promise<number>((resolve, reject) => {
    const request = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        path: "http://example.com/ordinary",
        headers: { "proxy-authorization": `Bearer ${token}` },
      },
      (proxyResponse) => {
        proxyResponse.resume();
        resolve(proxyResponse.statusCode!);
      },
    );
    request.on("error", reject);
    request.end();
  });
  expect(normalStatus).toBe(403);
  expect(upstream).not.toHaveBeenCalled();
});
