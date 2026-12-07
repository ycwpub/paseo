import { describe, expect, it } from "vitest";
import type {
  AlertTaskAuthBinding,
  AlertTroubleshooterConfig,
  AlertTroubleshooterTask,
} from "@getpaseo/protocol/messages";
import {
  AlertTaskAuthDiagnostics,
  originalTaskResources,
  type AlertTaskDiagnosticsPorts,
} from "./alert-task-auth-diagnostics.js";

const original: AlertTaskAuthBinding = {
  source: "task_creation",
  appId: "app-a",
  botId: "bot-a",
  botSource: "existing",
  credentialId: null,
  channel: "bot",
  bytedcliProfile: "byted-a",
  larkCliProfile: null,
  credentialRevision: "revision-a",
  actorOpenId: null,
  expiresAt: null,
};
const task: AlertTroubleshooterTask = {
  id: "task",
  recordId: "record",
  uniqueId: "unique",
  resultId: null,
  tableDate: "20261206",
  messageId: null,
  trigger: "manual",
  status: "running",
  matchedCount: 1,
  attempts: 1,
  queuedAt: "",
  updatedAt: "",
  agentId: "agent",
  error: null,
  originalAuth: original,
  originalResources: {
    attributionRecordRoot: {
      kind: "wiki",
      url: "https://example.feishu.cn/wiki/original",
      nodeToken: "original",
    },
    workspaceId: "workspace",
    workspaceCwd: "/original",
  },
};

function fixture(
  options: {
    current?: AlertTaskAuthBinding;
    saved?: AlertTroubleshooterTask;
    whoami?: unknown;
    resource?: unknown;
    whoamiStdout?: string;
    resourceStdout?: string;
    stderr?: string;
    resourceStderr?: unknown;
    failure?: unknown;
  } = {},
) {
  const calls: { command: string; args: string[]; env: NodeJS.ProcessEnv; cwd?: string }[] = [];
  let networkCalls = 0;
  const ports: AlertTaskDiagnosticsPorts = {
    peek: async () => options.saved ?? task,
    currentConfig: async () => ({}) as AlertTroubleshooterConfig,
    resolver: {
      taskAuthBinding: async () =>
        options.current ?? {
          ...original,
          source: "current_config",
          credentialRevision: "revision-b",
        },
      commandEnvironment: async () => ({
        FEISHU_BOT_APP_ID: "app-a",
        FEISHU_BOT_APP_SECRET: "secret-do-not-expose",
        BYTEDCLI_PROFILE: "byted-a",
      }),
    },
    network: {
      prepareScopedExecutionEnvironment: async () => {
        networkCalls++;
        return { PASEO_NETWORK: "managed" };
      },
    },
    executor: {
      findExecutable: async () => "/installed/lark-cli",
      execCommand: async (command, args, input) => {
        calls.push({ command, args, env: input?.env ?? {}, cwd: input?.cwd });
        if (options.failure) throw options.failure;
        return {
          stdout:
            (args[0] === "whoami" ? options.whoamiStdout : options.resourceStdout) ??
            JSON.stringify(
              args[0] === "whoami"
                ? (options.whoami ?? {
                    profile: "lark-a",
                    appId: "app-a",
                    identity: "bot",
                    available: true,
                    tokenStatus: "valid",
                  })
                : (options.resource ?? {
                    ok: true,
                    data: { node: { node_token: "original" }, secret: "secret-do-not-expose" },
                  }),
            ),
          stderr:
            args[0] !== "whoami" && options.resourceStderr
              ? JSON.stringify(options.resourceStderr)
              : (options.stderr ?? ""),
        };
      },
    },
    now: () => new Date("2026-12-06T00:00:00Z"),
  };
  return {
    diagnostics: new AlertTaskAuthDiagnostics(ports),
    calls,
    networkCalls: () => networkCalls,
  };
}

describe("task auth diagnosis", () => {
  it.each([
    ["identity", "stdout"],
    ["identity", "stderr"],
    ["resource", "stdout"],
    ["resource", "stderr"],
  ] as const)("R1 rejects unknown AuthError beside success in %s %s", async (phase, stream) => {
    const errorEnvelope = { type: "AuthError", subtype: "token_invalid" };
    const error = JSON.stringify(errorEnvelope);
    const success = JSON.stringify(
      phase === "identity"
        ? { appId: "app-a", identity: "bot", available: true, tokenStatus: "valid" }
        : { ok: true, code: 0, data: { node: { node_token: "original" } } },
    );
    const outputs = {
      identity: {
        stdout: { whoamiStdout: `${success}\n${error}` },
        stderr: { stderr: error },
      },
      resource: {
        stdout: { resourceStdout: `${success}\n${error}` },
        stderr: { resourceStderr: errorEnvelope },
      },
    };
    const f = fixture(outputs[phase][stream]);
    const result = await f.diagnostics.inspect("project", "task", true);
    expect(result[phase]).toEqual({ status: "failed", code: "cli_failed" });
    expect(result.resource.status).not.toBe("verified");
    expect(result.network.code).not.toBe("network_ok");
    expect(f.calls).toHaveLength(phase === "identity" ? 1 : 2);
  });
  it("R1 preserves benign type metadata on successful identity and resource envelopes", async () => {
    const f = fixture({
      whoami: { type: "identity", appId: "app-a", identity: "bot", tokenStatus: "valid" },
      resource: { type: "wiki_node", ok: true, code: 0, data: { node: {} } },
    });
    const result = await f.diagnostics.inspect("project", "task", true);
    expect(result.identity.code).toBe("identity_verified");
    expect(result.resource.code).toBe("read_ok");
    expect(f.calls).toHaveLength(2);
  });
  it.each([
    [{ code: 12345, data: { message: "fixture-denial" } }, undefined],
    [
      { ok: true, data: { node: {} } },
      { code: 12345, data: { message: "denial" } },
    ],
    [{ ok: true, code: 12345, data: { node: {} } }, undefined],
    [{ code: 0, data: { ok: false, message: "denial" } }, undefined],
    [
      { code: 0, data: { node: {} } },
      { ok: false, error: "denial" },
    ],
    [{ data: { message: "fixture-denial" } }, undefined],
  ])("never verifies inconsistent resource envelopes %j / %j", async (resource, resourceStderr) => {
    const f = fixture({ resource, resourceStderr });
    const result = await f.diagnostics.inspect("project", "task", true);
    expect(result.identity.code).toBe("identity_verified");
    expect(result.resource.status).not.toBe("verified");
    expect(result.resource.code).not.toBe("read_ok");
    expect(result.network.code).not.toBe("network_ok");
    expect(f.calls).toHaveLength(2);
  });
  it("captures supported larkoffice Wiki without widening URL boundaries", () => {
    const url = "https://bytedance.larkoffice.com/wiki/JjFNwNfcdijBxtkBQr8cwoi2nLd";
    expect(originalTaskResources(url).attributionRecordRoot?.nodeToken).toBe(
      "JjFNwNfcdijBxtkBQr8cwoi2nLd",
    );
    for (const invalid of [
      url.replace("https:", "http:"),
      url.replace(".com/", ".com:443/"),
      `${url}?secret=value`,
      `${url}?`,
      `${url}#fragment`,
      `${url}#`,
      url.replace("/wiki/", "/wiki/../wiki/"),
      url.replace("/wiki/", "/wiki/%2e%2e/wiki/"),
      `${url}/other`,
      url.replace("/wiki/", "/docx/"),
      url.replace("bytedance.", "user:password@bytedance."),
      url.replace("larkoffice.com", "larkoffice.com.attacker.test"),
    ])
      expect(originalTaskResources(invalid)).toEqual({});
  });
  it("separates original A and current B without using raw env or running a CLI", async () => {
    const f = fixture({
      current: {
        ...original,
        appId: "app-b",
        botId: "bot-b",
        bytedcliProfile: "byted-b",
        larkCliProfile: "lark-b",
      },
    });
    const result = await f.diagnostics.inspect("project", "task");
    expect(result.original.appId).toBe("app-a");
    expect(result.current.appId).toBe("app-b");
    expect(result.mismatches).toEqual(["appId", "botId", "bytedcliProfile"]);
    expect(result.hostPersonalOAuth.status).toBe("unknown");
    expect(f.calls).toEqual([]);
    expect(f.networkCalls()).toBe(0);
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("never borrows current Project binding or resource for legacy tasks", async () => {
    const f = fixture({
      saved: { ...task, originalAuth: undefined, originalResources: undefined },
    });
    const result = await f.diagnostics.inspect("project", "task", true);
    expect(result.original.source).toBe("unknown");
    expect(result.resource.status).toBe("not_checkable");
    expect(f.calls).toEqual([]);
  });

  it("reads only the recorded Wiki with the same managed environment and reports no write scope", async () => {
    const f = fixture();
    const result = await f.diagnostics.inspect("project", "task", true);
    expect(f.calls.map((c) => c.args)).toEqual([
      ["whoami"],
      ["wiki", "+node-get", "--node-token", "original", "--format", "json"],
    ]);
    expect(
      f.calls.every(
        (c) =>
          c.command === "/installed/lark-cli" &&
          c.env.PASEO_NETWORK === "managed" &&
          c.env.BYTEDCLI_PROFILE === "byted-a",
      ),
    ).toBe(true);
    expect(result.resource.status).toBe("verified");
    expect(result.scope.status).toBe("unknown");
    expect(result.attempted?.credentialRevision).toBe("revision-b");
    expect(result.actual?.larkCliProfile).toBe("lark-a");
    expect(JSON.stringify(result)).not.toContain("secret-do-not-expose");
  });

  it("rejects the supported top-level managed whoami app/user mismatch before resource execution", async () => {
    const f = fixture({
      whoami: {
        profile: "app-b",
        appId: "app-b",
        identity: "user",
        identitySource: "oauth",
        tokenStatus: "valid",
        onBehalfOf: { openId: "actor-b" },
      },
    });
    const result = await f.diagnostics.inspect("project", "task", true);
    expect(result.identity.status).toBe("mismatch");
    expect(result.actual?.channel).toBe("user");
    expect(result.actual?.actorOpenId).toBe("actor-b");
    expect(f.calls).toHaveLength(1);
  });

  it("does not treat input env or a successful unproven CLI envelope as actual identity proof", async () => {
    const f = fixture({ whoami: { ok: true, data: {} } });
    const result = await f.diagnostics.inspect("project", "task", true);
    expect(result.identity.status).toBe("unknown");
    expect(result.resource.status).toBe("not_checkable");
    expect(f.calls).toHaveLength(1);
  });

  it("rejects a resource identity envelope inconsistent with whoami", async () => {
    const f = fixture({
      resource: {
        ok: true,
        data: { node: { node_token: "original" } },
        identity: "user",
        appId: "app-b",
      },
    });
    const result = await f.diagnostics.inspect("project", "task", true);
    expect(result.identity.status).toBe("mismatch");
    expect(result.resource.status).toBe("not_checkable");
  });

  it("rejects expired whoami credentials without reading the original resource", async () => {
    const f = fixture({
      whoami: { appId: "app-a", identity: "bot", available: false, tokenStatus: "expired" },
    });
    const result = await f.diagnostics.inspect("project", "task", true);
    expect(result.identity.code).toBe("token_expired");
    expect(f.calls).toHaveLength(1);
  });

  it.each([
    ["permission_denied", "PermissionError", "access_denied"],
    ["scope_missing", "AuthError", "scope_missing"],
    ["token_expired", "AuthError", "token_expired"],
    ["network_failed", "NetworkError", "connection_failed"],
  ])("classifies stderr %s without disclosing raw errors", async (expected, type, subtype) => {
    const f = fixture({
      stderr: JSON.stringify({
        ok: false,
        error: { type, subtype, code: expected, message: "secret-do-not-expose" },
      }),
    });
    const result = await f.diagnostics.inspect("project", "task", true);
    expect(result.identity.code).toBe(expected);
    expect(JSON.stringify(result)).not.toContain("secret-do-not-expose");
    expect(f.calls).toHaveLength(1);
  });
});
