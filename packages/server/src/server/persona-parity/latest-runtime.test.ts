import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import { PersonalMediaRequests } from "@getpaseo/protocol/personal-media";
import { PERSONA_OPERATIONS, type PersonaModule } from "@getpaseo/protocol/persona-rpc";
import { openDaemonDatabase } from "../database/index.js";
import {
  PersonaParityRuntime,
  personaParitySchemas,
  type PersonaRuntimeOptions,
} from "./runtime.js";

function fixture(options: Partial<PersonaRuntimeOptions> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "persona-latest-"));
  const database = openDaemonDatabase({
    path: path.join(root, "paseo.db"),
    modules: personaParitySchemas,
    logger: pino({ level: "silent" }),
  });
  const runtime = new PersonaParityRuntime({ database, root, ...options });
  const call = (module: PersonaModule, operation: string, input = {}, mutate = false) =>
    runtime.dispatch(
      {
        type: mutate ? "persona.mutate.request" : "persona.query.request",
        payload: { requestId: "latest", module, operation, input },
      },
      { principalId: "owner", allows: () => true },
    );
  return {
    runtime,
    call,
    async close() {
      await runtime.close();
      database.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("the fixed envelope exposes every supported personal media method", () => {
  const exposed = new Set([
    ...PERSONA_OPERATIONS["personal-media"].query,
    ...PERSONA_OPERATIONS["personal-media"].mutate,
  ]);
  for (const method of Object.keys(PersonalMediaRequests))
    expect(exposed.has(method.replace("personal_media.", "")), method).toBe(true);
});

test("Connector SPI reads use the actual configured adapter and fence disabled sources", async () => {
  const f = fixture({
    connectorFactories: {
      github: async (source) => ({
        id: source.connectorId,
        kind: source.kind,
        account: source.account,
        capabilities: ["read", "search", "archive", "history", "files"],
        archive: async () => ({ items: [] }),
        search: async (args) => ({ query: args.query, items: [{ id: "issue-1" }] }),
        history: async () => ({ items: [{ id: "revision-1" }] }),
        files: async () => ({ bytesBase64: "Zml4dHVyZQ==" }),
        readPage: async () => ({ events: [], cursor: "1", hasMore: false }),
      }),
    },
  });
  try {
    expect(
      await f.call(
        "connector-runtime",
        "configure",
        { connectorId: "github", kind: "github", account: "fixture", settings: {}, enabled: true },
        true,
      ),
    ).not.toHaveProperty("payload.error");
    expect(
      await f.call("connector-runtime", "sourceCapabilities", { connectorId: "github" }),
    ).toMatchObject({ payload: { result: ["read", "search", "archive", "history", "files"] } });
    expect(
      await f.call("connector-runtime", "search", {
        connectorId: "github",
        args: { query: "fixture" },
      }),
    ).toMatchObject({ payload: { result: { query: "fixture", items: [{ id: "issue-1" }] } } });
    await f.call("connector-runtime", "revoke", { connectorId: "github" }, true);
    expect(
      await f.call("connector-runtime", "search", {
        connectorId: "github",
        args: { query: "fixture" },
      }),
    ).toHaveProperty("payload.error");
  } finally {
    await f.close();
  }
});

test("experience info reports only the configured portal and settings survive reopening", async () => {
  const f = fixture({ reviewOrigin: "https://reviews.example.test" });
  try {
    expect(await f.call("personal-experience", "info")).toMatchObject({
      payload: { result: { reviewPortalUrl: "https://reviews.example.test/persona-review" } },
    });
    expect(
      await f.call(
        "personal-experience",
        "setSettings",
        { expectedRevision: 0, avatar: "persona-pixel" },
        true,
      ),
    ).toMatchObject({ payload: { result: { revision: 1, avatar: "persona-pixel" } } });
    const second = new PersonaParityRuntime(f.runtime.options);
    try {
      expect(second.experienceSettings("owner")).toMatchObject({
        revision: 1,
        avatar: "persona-pixel",
      });
    } finally {
      await second.close();
    }
    expect(
      await f.call(
        "personal-experience",
        "setSettings",
        { expectedRevision: 0, avatar: "persona" },
        true,
      ),
    ).toMatchObject({ payload: { error: { code: "CONFLICT" } } });
  } finally {
    await f.close();
  }
  const unconfigured = fixture();
  try {
    expect(await unconfigured.call("personal-experience", "info")).toMatchObject({
      payload: { result: { reviewPortalUrl: null } },
    });
  } finally {
    await unconfigured.close();
  }
});

test("registered storage methods reach their validation instead of an undefined handler", async () => {
  const f = fixture();
  try {
    for (const [module, operation] of [
      ["personal-media", "recordings.materials"],
      ["personal-media", "calls.event"],
      ["personal-media", "subscriptions.item_state"],
      ["personal-experience", "ownerComment"],
    ] as const) {
      const result = await f.call(module, operation, {}, true);
      expect(result.payload.error?.code, `${module}/${operation}`).toBe("INVALID_INPUT");
    }
  } finally {
    await f.close();
  }
});
