import { expect, test, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { daemonConnectorFactories } from "./daemon-ports.js";
import { PersonaParityRuntime, personaParitySchemas } from "./runtime.js";
import { openDaemonDatabase } from "../database/index.js";
import {
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
} from "@getpaseo/protocol/messages";

test("resolvers default off and cannot use credentials for another owner, reference or API host", async () => {
  expect(daemonConnectorFactories({})).toEqual({});
  const factories = daemonConnectorFactories({
    PASEO_PERSONA_GITHUB_TOKEN: "test-only",
  });
  const source = {
    connectorId: "github-1",
    ownerId: "owner",
    scopeId: "personal:owner",
    credentialRef: "daemon:persona-github",
    kind: "github" as const,
    account: "account-1",
    settings: {},
    enabled: true,
  };
  for (const override of [
    { ownerId: "other" },
    { scopeId: "personal:other" },
    { credentialRef: "other" },
    { settings: { baseUrl: "https://example.invalid" } },
  ]) {
    await expect(factories.github!({ ...source, ...override })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  }
  const mail = daemonConnectorFactories({
    PASEO_PERSONA_MAIL_CONFIG_JSON: JSON.stringify({
      host: "mail.invalid",
      port: 993,
      secure: true,
      auth: { user: "owner@example.invalid", pass: "test-only" },
    }),
  });
  await expect(
    mail.mail!({
      ...source,
      kind: "mail",
      credentialRef: "daemon:persona-mail",
      account: "other@example.invalid",
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("RPC configured source uses the real GitHub resolver, persisted inbox, replay and revocation", async () => {
  const root = mkdtempSync(join(tmpdir(), "persona-source-"));
  const database = openDaemonDatabase({
    path: join(root, "daemon.db"),
    modules: personaParitySchemas,
    logger: pino({ level: "silent" }),
  });
  const runtime = new PersonaParityRuntime({
    database,
    root,
    connectorFactories: daemonConnectorFactories({
      PASEO_PERSONA_GITHUB_TOKEN: "test-only",
    }),
  });
  const fetched: string[] = [];
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    expect(init.headers).toMatchObject({ Authorization: "Bearer test-only" });
    expect(url.origin).toBe("https://api.github.com");
    fetched.push(url.pathname);
    return new Response(
      JSON.stringify([
        {
          id: "notification-1",
          updated_at: "2026-12-12T00:00:00Z",
          reason: "mention",
          subject: {
            title: "Actual adapter notification",
            type: "Issue",
            url: null,
          },
          repository: { full_name: "owner/repository" },
        },
      ]),
    );
  });
  const call = async (operation: string, input: unknown) => {
    const request = SessionInboundMessageSchema.parse(
      JSON.parse(
        JSON.stringify({
          type: "persona.mutate.request",
          payload: {
            requestId: "connector-1",
            module: "connector-runtime",
            operation,
            input,
          },
        }),
      ),
    );
    if (request.type !== "persona.mutate.request") throw new Error("Wrong envelope");
    return SessionOutboundMessageSchema.parse(
      JSON.parse(
        JSON.stringify(
          await runtime.dispatch(request, {
            principalId: "owner",
            allows: () => true,
          }),
        ),
      ),
    );
  };
  try {
    expect(
      await call("configure", {
        connectorId: "github-1",
        kind: "github",
        account: "account-1",
        credentialRef: "daemon:persona-github",
        settings: {},
        enabled: true,
      }),
    ).not.toHaveProperty("payload.error");
    expect(fetched).toEqual([]);
    expect(await call("sync", { connectorId: "github-1" })).toMatchObject({
      payload: { result: { ingested: 1 } },
    });
    expect(await call("sync", { connectorId: "github-1" })).toMatchObject({
      payload: { result: { replayed: 1 } },
    });
    expect(runtime.inbox.list({ ownerId: "owner", scopeId: "personal:owner" })).toHaveLength(1);
    expect(runtime.inbox.list({ ownerId: "other", scopeId: "personal:other" })).toEqual([]);
    expect(await call("revoke", { connectorId: "github-1" })).not.toHaveProperty("payload.error");
    expect(await call("sync", { connectorId: "github-1" })).toHaveProperty("payload.error");
    expect(fetched).toHaveLength(2);
    expect(
      JSON.stringify(database.read((sql) => sql.all("SELECT data FROM connector_runtime_sources"))),
    ).not.toContain("test-only");
  } finally {
    vi.unstubAllGlobals();
    await runtime.close();
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});
