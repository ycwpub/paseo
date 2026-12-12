import { createHmac } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RouterService } from "./service.js";
import { verifyIngress } from "./ingress.js";
import { parseRouterDecision } from "./decision.js";
import { sourceConfig } from "../../shared/router.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
const envelope = (id = "e1") => ({
  specVersion: "agentdock.source.v1",
  sourceId: "s1",
  eventId: id,
  eventType: "issue.created",
  dedupeKey: id,
  occurredAt: new Date().toISOString(),
  object: { type: "issue", id: "org/repo#1", title: "问题" },
  traceId: "trace",
  payload: {},
});
const headers = (body: string) => ({
  "x-agentdock-signature": `sha256=${createHmac("sha256", "secret").update(body).digest("hex")}`,
  "x-agentdock-timestamp": String(Date.now()),
});
async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), "dock-router-"));
  dirs.push(dir);
  const file = path.join(dir, "router.json");
  const send = vi.fn(async () => {});
  const handle = {
    id: "agent1",
    send,
    subscribe: vi.fn(() => () => {}),
    refresh: vi.fn(async () => ({ agent: { id: "agent1" } })),
  };
  const create = vi.fn(async () => {
    expect(JSON.parse(await readFile(file, "utf8")).events.length).toBeGreaterThan(0);
    return handle;
  });
  const paseo = {
    agents: { create, ref: () => handle },
  } as unknown as PaseoApi;
  const service = new RouterService(file, paseo);
  await service.saveSource({
    id: "s1",
    name: "来源",
    kind: "webhook",
    secrets: { signingSecret: "secret" },
    config: {
      correlation: { mode: "object", reopen: true },
      actions: ["comment"],
      allowedRepos: ["org/repo"],
      dryRun: false,
    },
  });
  return { file, service, paseo, send, create, handle };
}
describe("durable native router", () => {
  it("preserves connector-specific source configuration while validating routing policy", () => {
    expect(
      sourceConfig.parse({
        endpoint: "https://example.test/feed",
        interval: 30,
      }).endpoint,
    ).toBe("https://example.test/feed");
    expect(() => sourceConfig.parse({ cooldownMs: -1 })).toThrow();
  });
  it("verifies raw signatures and rejects stale, mismatched and oversized input", async () => {
    const { service } = await fixture();
    const source = await service.privateSource("s1");
    const body = JSON.stringify(envelope());
    expect(
      verifyIngress({ source, sourceId: "s1", body, headers: headers(body) }).correlationKey,
    ).toBe("issue:org/repo#1");
    expect(() =>
      verifyIngress({
        source,
        sourceId: "s1",
        body: body + " ",
        headers: headers(body),
      }),
    ).toThrow("SIGNATURE");
    expect(() =>
      verifyIngress({
        source,
        sourceId: "s1",
        body,
        headers: { ...headers(body), "x-agentdock-timestamp": "1" },
      }),
    ).toThrow("STALE");
    expect(() =>
      verifyIngress({
        source,
        sourceId: "s1",
        body,
        headers: headers(body),
        bodyLimitBytes: 1,
      }),
    ).toThrow("TOO_LARGE");
  });
  it("persists dedupe before dispatch and reuses the same case across restart", async () => {
    const { service, file, paseo, create, send } = await fixture();
    const body = JSON.stringify(envelope());
    const results = await Promise.all([
      service.ingest({ sourceId: "s1", body, headers: headers(body) }),
      service.ingest({ sourceId: "s1", body, headers: headers(body) }),
    ]);
    expect(results.filter((result) => result.duplicate)).toHaveLength(1);
    expect(create).toHaveBeenCalledTimes(1);
    const restarted = new RouterService(file, paseo);
    expect(
      (await restarted.ingest({ sourceId: "s1", body, headers: headers(body) })).duplicate,
    ).toBe(true);
    expect((await restarted.snapshot()).cases).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(await restarted.snapshot())).not.toContain('"signingSecret":"secret"');
    expect((await restarted.snapshot()).sources[0]).not.toHaveProperty("secrets");
  });
  it("queues during pause and requires explicit payload confirmation without external writes", async () => {
    const { service, send } = await fixture();
    await service.pause(true);
    const body = JSON.stringify(envelope());
    await service.ingest({ sourceId: "s1", body, headers: headers(body) });
    expect(send).not.toHaveBeenCalled();
    await service.pause(false);
    await service.tick();
    const snapshot = await service.snapshot();
    const c = snapshot.cases[0]!;
    await service.closeCase(c.id, "结束");
    expect((await service.snapshot()).cases[0]!.status).toBe("closed");
    await service.queueAction({
      sourceId: "s1",
      caseId: c.id,
      actionType: "comment",
      target: "org/repo#1",
      body: "结果",
      idempotencyKey: "reply1",
    });
    const action = (await service.snapshot()).actions[0]!;
    await expect(service.confirmAction(action.id, "wrong")).rejects.toThrow("CONFIRMATION");
    expect(action.status).toBe("awaiting_confirmation");
    expect(
      parseRouterDecision('{"decision":"create","reason":"ok","confidence":2}').decision,
    ).toBeUndefined();
    expect(
      parseRouterDecision('```json\n{"decision":"notify","reason":"ok","confidence":1}\n```')
        .decision?.decision,
    ).toBe("notify");
  });
  it("keeps closed cases closed during cooldown and reopens only on actual dispatch", async () => {
    const { service, send } = await fixture();
    const first = JSON.stringify(envelope());
    await service.ingest({
      sourceId: "s1",
      body: first,
      headers: headers(first),
    });
    const c = (await service.snapshot()).cases[0]!;
    await service.closeCase(c.id, "done");
    const second = JSON.stringify(envelope("e2"));
    await service.ingest({
      sourceId: "s1",
      body: second,
      headers: headers(second),
    });
    expect((await service.snapshot()).cases[0]!.status).toBe("closed");
    expect(send).toHaveBeenCalledOnce();
    await new Promise((resolve) => setTimeout(resolve, 1050));
    await service.tick();
    expect((await service.snapshot()).cases).toHaveLength(1);
    expect((await service.snapshot()).cases[0]!.status).toBe("waiting");
  });
  it("ignores initial idle snapshots and creates terminal reply drafts only after work", async () => {
    const { service, handle } = await fixture();
    let callback: (event: unknown) => void = () => {};
    handle.subscribe.mockImplementation(((listener: (event: unknown) => void) => {
      callback = listener;
      listener({
        kind: "upsert",
        agent: { status: "idle", updatedAt: "initial" },
      });
      return () => {};
    }) as never);
    const body = JSON.stringify(envelope());
    await service.ingest({ sourceId: "s1", body, headers: headers(body) });
    expect((await service.snapshot()).inbox.some((item) => item.kind === "worker.finished")).toBe(
      false,
    );
    callback({
      kind: "upsert",
      agent: { status: "running", updatedAt: "running" },
    });
    callback({ kind: "upsert", agent: { status: "idle", updatedAt: "done" } });
    await vi.waitFor(async () => expect((await service.snapshot()).actions).toHaveLength(1));
    expect((await service.snapshot()).actions[0]!.status).toBe("awaiting_confirmation");
  });
  it("rejects model-selected foreign workspaces and recovers after invalid JSON", async () => {
    const { service, handle } = await fixture();
    await service.saveSource({
      id: "s1",
      name: "模型",
      kind: "webhook",
      config: {
        dryRun: false,
        modelMode: true,
        correlation: { mode: "object" },
        cwd: "/safe",
      },
    });
    const run = vi
      .fn()
      .mockResolvedValueOnce({ status: "idle", lastMessage: "not json" })
      .mockResolvedValueOnce({
        status: "idle",
        lastMessage: JSON.stringify({
          decision: "create",
          reason: "test",
          confidence: 1,
          session: { mode: "create", workspace: "/foreign" },
        }),
      });
    Object.assign(handle, { run });
    const body = JSON.stringify(envelope());
    await service.ingest({ sourceId: "s1", body, headers: headers(body) });
    expect(run).toHaveBeenCalledTimes(2);
    expect((await service.snapshot()).cases).toHaveLength(0);
    expect((await service.snapshot()).events[0]!.decision?.decisionSource).toBe("fallback");
  });
  it("normalizes GitHub issue and comment correlation, rejects repo violations and ignores self echo", async () => {
    const { service } = await fixture();
    const source = await service.privateSource("s1");
    source.secrets.githubWebhookSecret = "github";
    const body = JSON.stringify({
      repository: { full_name: "org/repo" },
      issue: { number: 1, title: "issue" },
      sender: { login: "app[bot]", type: "Bot" },
      comment: { body: "<!-- agentdock:case:key --> result" },
      action: "created",
    });
    const input = {
      sourceId: "s1",
      source,
      body,
      github: true,
      headers: {
        "x-hub-signature-256": `sha256=${createHmac("sha256", "github")
          .update(body)
          .digest("hex")}`,
        "x-github-event": "issue_comment",
        "x-github-delivery": "d1",
      },
    };
    const result = verifyIngress(input);
    expect(result.envelope.eventType).toBe("issue_comment.created");
    expect(result.correlationKey).toBe("github:org/repo#1");
    expect(result.ignored).toBe(true);
    expect(() =>
      verifyIngress({
        ...input,
        source: {
          ...source,
          config: { ...source.config, allowedRepos: ["other/repo"] },
        },
      }),
    ).toThrow("REPO_NOT_ALLOWED");
  });
  it("expires durable watches and dispatches expiry notices through the native router", async () => {
    const { service, handle, send } = await fixture();
    await service.saveSource({
      id: "s1",
      name: "watch",
      kind: "webhook",
      config: { dryRun: false, modelMode: true },
    });
    Object.assign(handle, {
      run: vi.fn(async () => ({
        status: "idle",
        lastMessage: JSON.stringify({
          decision: "create",
          reason: "watch",
          confidence: 1,
          watch: {
            on: ["issue.updated"],
            until: new Date(Date.now() - 1000).toISOString(),
          },
        }),
      })),
    });
    const body = JSON.stringify(envelope());
    await service.ingest({ sourceId: "s1", body, headers: headers(body) });
    expect((await service.snapshot()).watches[0]!.status).toBe("active");
    await service.tick();
    expect((await service.snapshot()).watches[0]!.status).toBe("expired");
    expect(send.mock.calls.flat().join(" ")).toContain("watch");
  });
  it("deduplicates confirmed comment markers using reads only and classifies throttling", async () => {
    const { file, paseo, service } = await fixture();
    const fetcher = vi.fn(async (_url, init) => {
      expect(init?.method).not.toBe("POST");
      return new Response(JSON.stringify([{ body: "<!-- agentdock:s1:existing --> result" }]), {
        status: 200,
      });
    }) as unknown as typeof fetch;
    const outbox = new RouterService(file, paseo, fetcher);
    await outbox.queueAction({
      sourceId: "s1",
      actionType: "comment",
      target: "org/repo#1",
      body: "result",
      idempotencyKey: "existing",
    });
    await outbox.queueAction({
      sourceId: "s1",
      actionType: "comment",
      target: "org/repo#1",
      body: "result",
      idempotencyKey: "existing",
    });
    expect((await outbox.snapshot()).actions).toHaveLength(1);
    let action = (await outbox.snapshot()).actions[0]!;
    await outbox.confirmAction(action.id, action.confirmationDigest);
    await outbox.tick();
    expect((await outbox.snapshot()).actions[0]!.status).toBe("succeeded");
    const limited = new RouterService(
      file,
      paseo,
      vi.fn(
        async () =>
          new Response("rate limited", {
            status: 429,
            headers: { "retry-after": "60" },
          }),
      ) as unknown as typeof fetch,
    );
    await limited.queueAction({
      sourceId: "s1",
      actionType: "comment",
      target: "org/repo#1",
      body: "later",
      idempotencyKey: "later",
    });
    action = (await limited.snapshot()).actions[1]!;
    await limited.confirmAction(action.id, action.confirmationDigest);
    await limited.tick();
    expect((await limited.snapshot()).actions[1]!.status).toBe("throttled");
    service.close();
    outbox.close();
    limited.close();
  });
});
