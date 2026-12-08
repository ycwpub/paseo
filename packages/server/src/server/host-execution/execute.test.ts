import { describe, expect, it, vi } from "vitest";
import { createExecutionAuthority } from "./authority.js";
import { createCredentialLeaseManager } from "./credential-lease.js";
import { createHostCommandExecutor, type SpawnPort, type SpawnResult } from "./execute.js";
import type { FrozenExecutionPrincipal, HostExecutionRequest } from "./broker.js";
import type { CommandPolicy } from "./command-policy.js";

const SECRET = "actor-secret-7f3a";
const actor: FrozenExecutionPrincipal = { principal: "union:u1", unionId: "u1", openId: null };

const policy: CommandPolicy = {
  version: 3,
  deny: [{ executable: "shred", classification: "write" }],
  rules: [
    { executable: "ls", classification: "read" },
    { executable: "rm", classification: "write" },
  ],
};

const OK_RESULT: SpawnResult = { stdout: "", stderr: "", exitCode: 0 };

function makeClock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

function makeRequest(overrides: Partial<HostExecutionRequest> = {}): HostExecutionRequest {
  return {
    executable: "rm",
    args: ["-rf", "/tmp/x"],
    policy,
    policyVersion: 3,
    actor,
    ...overrides,
  };
}

function makeExecutor(spawnImpl?: SpawnPort) {
  const authority = createExecutionAuthority();
  const credentialLease = createCredentialLeaseManager({ randomSecret: () => SECRET });
  const spawn = spawnImpl ?? vi.fn<SpawnPort>(async () => OK_RESULT);
  const executor = createHostCommandExecutor({ authority, credentialLease, spawn });
  return { authority, credentialLease, spawn, executor };
}

/** 授发一个与默认 request 匹配的 grant 并返回 grantId。 */
function grantVerified(
  authority: ReturnType<typeof createExecutionAuthority>,
  overrides: Partial<{ principal: FrozenExecutionPrincipal; policyRevision: number }> = {},
): string {
  const grant = authority.grant({
    principal: overrides.principal ?? actor,
    agentId: "agent-1",
    sessionId: "session-1",
    turnId: "turn-1",
    policyRevision: overrides.policyRevision ?? 3,
  });
  if (!grant.ok) throw new Error("grant failed");
  return grant.grant.grantId;
}

describe("host command executor", () => {
  it("deny 决策直接拒绝且不 spawn", async () => {
    const { spawn, executor } = makeExecutor();
    const outcome = await executor.execute({
      request: makeRequest({ executable: "shred", args: [] }),
    });
    expect(outcome).toEqual({ ok: false, decision: "deny", reason: "denied-by-policy" });
    expect(spawn).not.toHaveBeenCalled();
  });

  it("machine 决策直接 spawn 且 env 为空", async () => {
    const { spawn, executor } = makeExecutor();
    const outcome = await executor.execute({
      request: makeRequest({ executable: "ls", args: [] }),
    });
    expect(outcome).toEqual({ ok: true, decision: "machine", result: OK_RESULT });
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]?.[0]).toEqual({ executable: "ls", args: [], env: {} });
  });

  it("actor 决策在核验与租约通过后注入凭据并回收租约", async () => {
    const { authority, credentialLease, spawn, executor } = makeExecutor();
    const grantId = grantVerified(authority);

    const outcome = await executor.execute({ request: makeRequest(), grantId });

    expect(outcome).toEqual({ ok: true, decision: "actor", result: OK_RESULT });
    expect(spawn).toHaveBeenCalledTimes(1);
    const call = spawn.mock.calls[0]?.[0];
    expect(call?.executable).toBe("rm");
    expect(call?.env).toEqual({ PASEO_ACTOR_CREDENTIAL: SECRET });
    // spawn 返回后租约已回收，secret 被清除。
    const releasedLease = credentialLease.list().find((lease) => lease.grantId === grantId);
    expect(releasedLease?.status).toBe("released");
    expect(credentialLease.materializeSecret(releasedLease?.leaseId ?? "")).toEqual({
      ok: false,
      reason: "released",
    });
  });

  it("actor 决策缺 grantId 返回 missing-grant 且不 spawn", async () => {
    const { spawn, executor } = makeExecutor();
    const outcome = await executor.execute({ request: makeRequest() });
    expect(outcome).toEqual({ ok: false, decision: "actor", reason: "missing-grant" });
    expect(spawn).not.toHaveBeenCalled();
  });

  it("actor verify 失败映射 identity-mismatch / policy-revision-mismatch 且不 spawn", async () => {
    const { authority, spawn, executor } = makeExecutor();
    const identityGrantId = grantVerified(authority);
    // grant 冻结 policyRevision=2，request 仍为 3：broker 通过，authority 层校验失败。
    const revisionGrantId = grantVerified(authority, { policyRevision: 2 });

    const other: FrozenExecutionPrincipal = { principal: "union:u2", unionId: "u2", openId: null };
    expect(
      await executor.execute({ request: makeRequest({ actor: other }), grantId: identityGrantId }),
    ).toEqual({ ok: false, decision: "actor", reason: "identity-mismatch" });

    expect(await executor.execute({ request: makeRequest(), grantId: revisionGrantId })).toEqual({
      ok: false,
      decision: "actor",
      reason: "policy-revision-mismatch",
    });

    expect(spawn).not.toHaveBeenCalled();
  });

  it("actor verify 失败映射 grant-expired 且不 spawn", async () => {
    const clock = makeClock();
    const authority = createExecutionAuthority({ now: clock.now, defaultGrantTtlMs: 1000 });
    const credentialLease = createCredentialLeaseManager({ randomSecret: () => SECRET });
    const spawn = vi.fn<SpawnPort>(async () => OK_RESULT);
    const executor = createHostCommandExecutor({ authority, credentialLease, spawn });

    const grant = authority.grant({
      principal: actor,
      agentId: "agent-1",
      sessionId: "session-1",
      turnId: "turn-1",
      policyRevision: 3,
    });
    if (!grant.ok) throw new Error("grant failed");
    clock.advance(2000);

    const outcome = await executor.execute({
      request: makeRequest(),
      grantId: grant.grant.grantId,
    });
    expect(outcome).toEqual({ ok: false, decision: "actor", reason: "grant-expired" });
    expect(spawn).not.toHaveBeenCalled();
  });

  it("actor verify 失败映射 grant-revoked 且不 spawn", async () => {
    const { authority, spawn, executor } = makeExecutor();
    const grantId = grantVerified(authority);
    expect(authority.revoke(grantId)).toBe(true);

    const outcome = await executor.execute({ request: makeRequest(), grantId });
    expect(outcome).toEqual({ ok: false, decision: "actor", reason: "grant-revoked" });
    expect(spawn).not.toHaveBeenCalled();
  });

  it("凭据不泄漏：返回结构与日志均不含 secret 明文", async () => {
    const { authority, spawn, executor } = makeExecutor();
    const grantId = grantVerified(authority);

    const logs: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    };
    try {
      const outcome = await executor.execute({ request: makeRequest(), grantId });
      expect(JSON.stringify(outcome)).not.toContain(SECRET);
      expect(process.env.PASEO_ACTOR_CREDENTIAL).toBeUndefined();
      expect(logs.join("\n")).not.toContain(SECRET);
    } finally {
      console.log = originalLog;
    }

    // spawn 收到的 env 是唯一携带 secret 的位置，其余字段不含 secret。
    const call = spawn.mock.calls[0]?.[0];
    expect(call?.env?.PASEO_ACTOR_CREDENTIAL).toBe(SECRET);
    expect(call?.executable).not.toContain(SECRET);
    expect(JSON.stringify(call?.args)).not.toContain(SECRET);
  });
});
