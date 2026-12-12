import { mkdtemp, readFile, rm, writeFile, chmod } from "node:fs/promises";
import { createServer } from "node:http";
import { createHmac } from "node:crypto";
import { tmpdir, hostname } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { NotificationEngine, evaluateRule } from "./service.js";
import {
  buildWebhookRequest,
  deliverWebhook,
  commandConfirmationPath,
  commandFingerprint,
} from "./delivery.js";
import {
  commandSchema,
  notificationConfigSchema,
  webhookSchema,
  type NotificationEvent,
} from "../../shared/notifications.js";

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const release of cleanup.splice(0).toReversed()) await release();
});
const event: NotificationEvent = {
  id: "n1",
  agentId: "a",
  turnId: "t",
  title: "测试任务",
  text: "已完成",
  kind: "completed",
  origin: "normal",
  durationMs: 20_000,
  at: 1000,
  urgent: false,
  ask: false,
  batchCount: 1,
};
async function engine() {
  const dir = await mkdtemp(path.join(tmpdir(), "paseo-notification-test-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const service = new NotificationEngine(path.join(dir, "notifications.json"));
  cleanup.push(() => service.close());
  return { service, dir };
}
async function receiver(
  response: (attempt: number) => { code: number; body: string; delay?: number },
) {
  const requests: Array<{
    body: string;
    headers: import("node:http").IncomingHttpHeaders;
    url: string;
  }> = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({ body, headers: req.headers, url: req.url! });
    const reply = response(requests.length);
    const timer = setTimeout(() => {
      timers.delete(timer);
      res.writeHead(reply.code);
      res.end(reply.body);
    }, reply.delay ?? 0);
    timers.add(timer);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(async () => {
    timers.forEach(clearTimeout);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("receiver address");
  return { url: `http://127.0.0.1:${address.port}/hook`, requests };
}
test("normal/scheduled/internal scopes and duration gate apply only to completed", () => {
  const config = notificationConfigSchema.parse({});
  expect(evaluateRule(event, config)).toBe("deliver");
  expect(evaluateRule({ ...event, durationMs: 1 }, config)).toBe("below_min_duration");
  expect(evaluateRule({ ...event, kind: "failed", durationMs: 1 }, config)).toBe("deliver");
  expect(evaluateRule({ ...event, kind: "waiting_approval", durationMs: 1 }, config)).toBe(
    "deliver",
  );
  expect(evaluateRule({ ...event, origin: "scheduled" }, config)).toBe("scheduled_failed_only");
  expect(evaluateRule({ ...event, kind: "failed", origin: "scheduled" }, config)).toBe("deliver");
  expect(evaluateRule({ ...event, origin: "internal" }, config)).toBe("internal_origin");
  expect(evaluateRule({ ...event, kind: "canceled" }, config)).toBe("user_stopped");
});
test("all eight adapters produce protocol bodies and forbid automatic mentions", () => {
  for (const preset of [
    "generic",
    "lark",
    "dingtalk",
    "wecom",
    "bark",
    "ntfy",
    "slack",
    "discord",
  ] as const) {
    const request = buildWebhookRequest(
      webhookSchema.parse({ id: preset, preset, url: "http://localhost/hook" }),
      event,
    );
    expect(request.body).toContain("已完成");
    if (preset !== "ntfy") expect(() => JSON.parse(request.body)).not.toThrow();
    else expect(request.headers.Title).toMatch(/^=\?UTF-8\?B\?/);
    if (preset === "discord")
      expect(JSON.parse(request.body).allowed_mentions).toEqual({ parse: [] });
  }
});
test("generic signature, retries and semantic HTTP errors use a real receiver", async () => {
  const remote = await receiver((attempt) => ({
    code: attempt === 1 ? 503 : 200,
    body: "ok",
  }));
  const hook = webhookSchema.parse({
    id: "h",
    url: remote.url,
    secret: "private-key",
    retries: 1,
  });
  expect((await deliverWebhook(hook, event)).ok).toBe(true);
  expect(remote.requests).toHaveLength(2);
  expect(remote.requests[0]!.headers["x-paseo-signature"]).toBe(
    `sha256=${createHmac("sha256", "private-key").update(remote.requests[0]!.body).digest("hex")}`,
  );
  const bad = await receiver(() => ({
    code: 200,
    body: '{"errcode":310000,"errmsg":"private-key"}',
  }));
  const result = await deliverWebhook(
    webhookSchema.parse({ ...hook, url: bad.url, preset: "dingtalk" }),
    event,
  );
  expect(result.ok).toBe(false);
  expect(JSON.stringify(result)).not.toContain("private-key");
});
test("timeout and abort release HTTP requests", async () => {
  const remote = await receiver(() => ({ code: 200, body: "ok", delay: 2000 }));
  const result = await deliverWebhook(
    webhookSchema.parse({
      id: "h",
      url: remote.url,
      timeoutMs: 100,
      retries: 0,
    }),
    event,
  );
  expect(result).toMatchObject({ ok: false, error: "请求超时" });
});
test("config persists and public snapshots never disclose URL/header/signing secrets", async () => {
  const { service, dir } = await engine();
  await service.updateConfig({
    webhooks: [
      {
        id: "h",
        url: "https://example.test/private-token?key=query-token",
        headers: { Authorization: "Bearer private-token" },
        secret: "sign-token",
      },
    ],
  });
  expect(JSON.stringify(await service.snapshot())).not.toMatch(
    /private-token|query-token|sign-token/,
  );
  const publicConfig = (await service.snapshot()).config;
  await service.updateConfig(publicConfig);
  const saved = JSON.parse(await readFile(path.join(dir, "notifications.json"), "utf8"));
  expect(saved.config.webhooks[0].secret).toBe("sign-token");
  expect(saved.config.webhooks[0].headers.Authorization).toBe("Bearer private-token");
  expect(
    (await new NotificationEngine(path.join(dir, "notifications.json")).snapshot()).config
      .webhooks[0]!.url,
  ).toBe(publicConfig.webhooks[0]!.url);
});
test("semantic cooldown, batching, remote-away gate and urgent/ask bypass", async () => {
  const remote = await receiver(() => ({ code: 200, body: "ok" }));
  const { service } = await engine();
  await service.updateConfig({
    batchWindowMs: 10000,
    remoteOnlyWhenAway: true,
    webhooks: [{ id: "h", url: remote.url }],
  });
  service.presence("client", true);
  expect(await service.emit(event)).toBe("queued");
  expect(await service.emit({ ...event, id: "n2" })).toBe("cooldown");
  await service.flush();
  expect(remote.requests).toHaveLength(0);
  expect(await service.emit({ ...event, id: "n3", kind: "notify", urgent: true })).toBe(
    "delivered",
  );
  expect(remote.requests).toHaveLength(1);
  expect(await service.emit({ ...event, id: "n4", kind: "notify", ask: true })).toBe("delivered");
  expect(remote.requests).toHaveLength(2);
  service.presence("client", false);
  await service.emit({ ...event, id: "n5", turnId: "t2" });
  await service.emit({ ...event, id: "n6", turnId: "t3" });
  await service.flush();
  expect(JSON.parse(remote.requests.at(-1)!.body).batchCount).toBe(2);
});
test("local command requires host-side fingerprint confirmation", async () => {
  const { service } = await engine();
  await expect(
    service.updateConfig({
      command: { enabled: true, executable: "/usr/bin/true", args: [] },
    }),
  ).rejects.toThrow(/主机/);
});

test("editing a webhook without secret fields preserves credentials rather than erasing them", async () => {
  const { service, dir } = await engine();
  await service.updateConfig({
    webhooks: [
      {
        id: "h",
        url: "https://example.test/token",
        secret: "keep",
        headers: { Authorization: "keep-header" },
      },
    ],
  });
  await service.updateConfig({
    webhooks: [{ id: "h", url: "https://example.test/token", name: "renamed" }],
  });
  const saved = JSON.parse(await readFile(path.join(dir, "notifications.json"), "utf8"));
  expect(saved.config.webhooks[0].secret).toBe("keep");
  expect(saved.config.webhooks[0].headers.Authorization).toBe("keep-header");
});

test("native receipt is immediate while remote messages batch; changed summary does not defeat terminal cooldown", async () => {
  const { dir } = await engine();
  const received: unknown[] = [];
  const service = new NotificationEngine(path.join(dir, "immediate.json"), async (message) => {
    received.push(message);
    return { status: "sent", notificationId: "local" };
  });
  cleanup.push(() => service.close());
  await service.updateConfig({ batchWindowMs: 10000 });
  await service.emit(event);
  expect(received).toHaveLength(1);
  expect(await service.emit({ ...event, id: "other-id", text: "不同摘要" })).toBe("cooldown");
  await service.flush();
  expect(received).toHaveLength(1);
});

test.each(["generic", "lark", "dingtalk", "wecom", "bark", "ntfy", "slack", "discord"] as const)(
  "%s adapter validates real HTTP receiver response",
  async (preset) => {
    const replies = {
      generic: "ok",
      lark: '{"code":0}',
      dingtalk: '{"errcode":0}',
      wecom: '{"errcode":0}',
      bark: '{"code":200}',
      ntfy: '{"id":"local"}',
      slack: "ok",
      discord: "",
    };
    const remote = await receiver(() => ({
      code: preset === "discord" ? 204 : 200,
      body: replies[preset],
    }));
    const report = await deliverWebhook(
      webhookSchema.parse({
        id: preset,
        preset,
        url: remote.url,
        secret: "local-test-key",
        retries: 0,
      }),
      event,
    );
    expect(report.ok).toBe(true);
    expect(remote.requests).toHaveLength(1);
    if (preset === "lark") {
      const payload = JSON.parse(remote.requests[0]!.body);
      expect(payload.sign).toBe(
        createHmac("sha256", `${payload.timestamp}\nlocal-test-key`).update("").digest("base64"),
      );
    }
    if (preset === "dingtalk") {
      const url = new URL(remote.requests[0]!.url, remote.url);
      expect(url.searchParams.get("sign")).toBe(
        createHmac("sha256", "local-test-key")
          .update(`${url.searchParams.get("timestamp")}\nlocal-test-key`)
          .digest("base64"),
      );
    }
  },
);

test("host-confirmed command runs without shell and persists real stdin receipt", async () => {
  const { service, dir } = await engine();
  const destination = path.join(dir, "command-receipt.json");
  const command = commandSchema.parse({
    enabled: false,
    executable: process.execPath,
    args: [
      "-e",
      "let data='';process.stdin.on('data',x=>data+=x);process.stdin.on('end',()=>require('fs').writeFileSync(process.argv[1],data));",
      destination,
    ],
  });
  await service.updateConfig({ command });
  const confirmation = commandConfirmationPath(dir, command);
  await writeFile(
    confirmation,
    JSON.stringify({
      fingerprint: commandFingerprint(command),
      host: hostname(),
    }),
    { mode: 0o600 },
  );
  await service.updateConfig({ command: { ...command, enabled: true } });
  expect((await service.test("command")).ok).toBe(true);
  expect(JSON.parse(await readFile(destination, "utf8")).kind).toBe("notify");
  await chmod(confirmation, 0o644);
  expect((await service.test("command")).ok).toBe(false);
});

test("plugin close aborts in-flight receiver and drops pending timers", async () => {
  const remote = await receiver(() => ({ code: 200, body: "ok", delay: 1000 }));
  const { service } = await engine();
  await service.updateConfig({
    native: false,
    webhooks: [{ id: "h", url: remote.url, timeoutMs: 1000, retries: 3 }],
  });
  const delivery = service.emit({ ...event, kind: "notify", urgent: true });
  await new Promise((resolve) => setTimeout(resolve, 20));
  await service.close();
  expect(await delivery).toBe("not_delivered");
  expect(await service.emit(event)).toBe("closed");
});
