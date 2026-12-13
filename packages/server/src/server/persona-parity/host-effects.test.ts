import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFile, readFile } from "node:fs/promises";
import { generateKeyPairSync, createHash, sign } from "node:crypto";
import pino from "pino";
import { expect, test } from "vitest";
import type { PersonaModule } from "@getpaseo/protocol/persona-rpc";
import { openDaemonDatabase } from "../database/index.js";
import {
  PersonaParityRuntime,
  personaParitySchemas,
  type PersonaRuntimeOptions,
} from "./runtime.js";
import { daemonExtensionPorts } from "./daemon-ports.js";
import { verifyInstalledExtension } from "./extension-effects.js";

function fixture(options: Partial<PersonaRuntimeOptions> = {}) {
  const root = mkdtempSync(join(tmpdir(), "persona-effects-"));
  const database = openDaemonDatabase({
    path: join(root, "daemon.db"),
    modules: personaParitySchemas,
    logger: pino({ level: "silent" }),
  });
  const runtime = new PersonaParityRuntime({ ...options, database, root });
  return {
    root,
    runtime,
    call: (
      module: PersonaModule,
      operation: string,
      input: Record<string, unknown> = {},
      lane = "mutate",
      principalId = "owner",
    ) =>
      runtime.dispatch(
        {
          type: lane === "query" ? "persona.query.request" : "persona.mutate.request",
          payload: { requestId: "effects-1", module, operation, input },
        },
        { principalId, allows: () => true },
      ),
    async close() {
      await runtime.close();
      database.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("native register/connect/poll uses one authenticated device service; claim is never a query", async () => {
  let trusted = true;
  const f = fixture({
    native: {
      resolve: (principal) => {
        if (principal === "device-auth" && trusted)
          return { ownerId: "owner", deviceId: "native-1" };
        return principal === "owner" ? { ownerId: "owner" } : null;
      },
      allowsScope: () => trusted,
      allowsAgent: () => false,
    },
  });
  try {
    expect(
      (
        await f.call(
          "device-tools",
          "register",
          {
            name: "Native",
            platform: "macos",
            capabilities: ["contacts.search"],
          },
          "mutate",
          "device-auth",
        )
      ).payload.error,
    ).toBeUndefined();
    expect(
      (await f.call("device-tools", "connect", {}, "mutate", "device-auth")).payload.error,
    ).toBeUndefined();
    expect(
      (await f.call("device-tools", "claim", {}, "mutate", "device-auth")).payload.result,
    ).toBeNull();
    expect((await f.call("device-tools", "devices", {}, "query")).payload.result).toEqual([
      expect.objectContaining({ deviceId: "native-1", online: true }),
    ]);
    expect(
      (await f.call("device-tools", "claim", {}, "query", "device-auth")).payload.error?.code,
    ).toBe("INVALID_OPERATION");
    expect(
      (await f.call("device-tools", "register", { deviceId: "spoofed" }, "mutate", "stranger"))
        .payload.error,
    ).toBeDefined();
    trusted = false;
    expect(
      (await f.call("device-tools", "claim", {}, "mutate", "device-auth")).payload.error,
    ).toBeDefined();
  } finally {
    await f.close();
  }
});

test("health reads require daemon opt-in plus an active original grant; caller cannot select grant", async () => {
  let enabled = true;
  const f = fixture({
    health: (authority) =>
      enabled && authority.principalId === "owner" ? { grantId: "health-1", manage: true } : null,
  });
  try {
    expect(
      (
        await f.call("domains", "health.authorize", {
          id: "health-1",
          expectedVersion: 0,
        })
      ).payload.error,
    ).toBeUndefined();
    expect((await f.call("domains", "health.listIntakes", {}, "query")).payload.result).toEqual([]);
    expect(
      (await f.call("domains", "health.listIntakes", { healthGrantId: "health-1" }, "query"))
        .payload.error?.code,
    ).toBe("FORBIDDEN");
    expect(
      (await f.call("domains", "health.listIntakes", {}, "query", "stranger")).payload.error,
    ).toBeDefined();
    enabled = false;
    expect((await f.call("domains", "health.listIntakes", {}, "query")).payload.error?.code).toBe(
      "UNAVAILABLE",
    );
  } finally {
    await f.close();
  }
});

test("signed market retains real bytes and refuses unsigned executable entry or changed files", async () => {
  const keys = generateKeyPairSync("ed25519");
  const artifact = Buffer.from(
    JSON.stringify({
      format: 1,
      files: { "main.js": Buffer.from("signed entry").toString("base64") },
    }),
  );
  const ports = daemonExtensionPorts({
    PASEO_PERSONA_EXTENSION_TRUST_JSON: JSON.stringify({
      keys: { test: keys.publicKey.export({ type: "spki", format: "pem" }) },
      packages: { demo: { runtime: process.execPath } },
    }),
  })!;
  const f = fixture({ extension: { ...ports, fetch: async () => artifact } });
  const install = async (entry: string, version: string) => {
    const catalog = Buffer.from(
      JSON.stringify({
        revision: version,
        packages: [
          {
            manifest: {
              protocol: 1,
              id: "demo",
              version,
              command: ["node", entry],
              contributes: [],
              dependencies: {},
            },
            source: {
              kind: "https",
              url: "https://example.com/bundle",
              digest: `sha256:${createHash("sha256").update(artifact).digest("hex")}`,
            },
          },
        ],
      }),
    );
    const preview = await f.call("extension-compatibility", "preview", {
      catalogBase64: catalog.toString("base64"),
      signatureBase64: sign(null, catalog, keys.privateKey).toString("base64"),
      keyId: "test",
      packageId: "demo",
    });
    expect(preview.payload.error).toBeUndefined();
    const installed = await f.call("extension-compatibility", "commit", {
      previewId: (preview.payload.result as { id: string }).id,
    });
    expect(installed.payload.error).toBeUndefined();
    return f.runtime.market.installed("demo")!;
  };
  try {
    const installed = await install("main.js", "1.0.0");
    expect((await verifyInstalledExtension(installed)).command).toEqual(["node", "main.js"]);
    await writeFile(join(installed.path, "main.js"), "tampered");
    await expect(verifyInstalledExtension(installed)).rejects.toThrow(/digest changed/);
    const missing = await install("outside.js", "2.0.0");
    await expect(verifyInstalledExtension(missing)).rejects.toThrow(/entry/);
  } finally {
    await f.close();
  }
});

test("granted signed extension runs the actual restricted JSON-RPC process and brokers real file writes", async () => {
  const keys = generateKeyPairSync("ed25519");
  const script = `const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');require('node:readline').createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);if(m.method==='initialize')send({jsonrpc:'2.0',id:m.id,result:{protocol:1,id:'demo',version:'1.0.0'}});else if(m.method==='ui.write'){global.original=m.id;send({jsonrpc:'2.0',id:'file',method:'host.file_write',params:{contribution:'ui:panel',path:m.params.params.path,text:'actual extension process'}})}else if(m.id==='file')send({jsonrpc:'2.0',id:global.original,result:m.error?'denied':'written'});});`;
  const artifact = Buffer.from(
    JSON.stringify({
      format: 1,
      files: { "main.cjs": Buffer.from(script).toString("base64") },
    }),
  );
  const f = fixture({
    extension: {
      keys: { test: keys.publicKey },
      fetch: async () => artifact,
      resolve: async (authority, installed) =>
        authority.principalId === "owner"
          ? {
              executable: process.execPath,
              args: [join(installed.path, "main.cjs")],
              files: [
                {
                  root: f.root,
                  path: "note",
                  contribution: "ui:panel",
                  write: true,
                },
              ],
              network: [],
            }
          : null,
    },
  });
  try {
    await writeFile(join(f.root, "note"), "before");
    const catalog = Buffer.from(
      JSON.stringify({
        revision: "1",
        packages: [
          {
            manifest: {
              protocol: 1,
              id: "demo",
              version: "1.0.0",
              command: ["node", "main.cjs"],
              contributes: [{ point: "ui", id: "panel", version: 1, methods: ["ui.write"] }],
              dependencies: {},
            },
            source: {
              kind: "https",
              url: "https://example.com/bundle",
              digest: `sha256:${createHash("sha256").update(artifact).digest("hex")}`,
            },
          },
        ],
      }),
    );
    const preview = await f.call("extension-compatibility", "preview", {
      catalogBase64: catalog.toString("base64"),
      signatureBase64: sign(null, catalog, keys.privateKey).toString("base64"),
      keyId: "test",
      packageId: "demo",
    });
    expect(preview.payload.error).toBeUndefined();
    expect(
      (
        await f.call("extension-compatibility", "commit", {
          previewId: (preview.payload.result as { id: string }).id,
        })
      ).payload.error,
    ).toBeUndefined();
    expect(
      (
        await f.call("extension-compatibility", "start", {
          packageId: "demo",
          runId: "extension-1",
        })
      ).payload.error,
    ).toBeUndefined();
    const command = {
      runId: "extension-1",
      contribution: "ui:panel",
      method: "ui.write",
      params: { path: "note" },
    };
    expect((await f.call("extension-compatibility", "call", command)).payload.result).toBe(
      "written",
    );
    expect(await readFile(join(f.root, "note"), "utf8")).toBe("actual extension process");
    expect(
      (
        await f.call("extension-compatibility", "call", {
          ...command,
          params: { path: "../ungranted" },
        })
      ).payload.result,
    ).toBe("denied");
    expect(
      (await f.call("extension-compatibility", "call", command, "mutate", "other")).payload.error
        ?.code,
    ).toBe("FORBIDDEN");
    expect(
      (
        await f.runtime.dispatch(
          {
            type: "persona.mutate.request",
            payload: {
              requestId: "revoke",
              module: "extension-compatibility",
              operation: "call",
              input: command,
            },
          },
          { principalId: "owner", allows: () => false },
        )
      ).payload.error?.code,
    ).toBe("FORBIDDEN");
    expect((await f.call("extension-compatibility", "call", command)).payload.error).toBeDefined();
    expect(
      (
        await f.call("extension-compatibility", "stop", {
          runId: "extension-1",
        })
      ).payload.error,
    ).toBeUndefined();
    expect((await f.call("extension-compatibility", "call", command)).payload.error).toBeDefined();
  } finally {
    await f.close();
  }
});

test("native RPC requires exact original permission and device confirmation, retains actual result without a second claim", async () => {
  let permission = true;
  const f = fixture({
    native: {
      resolve: (principal) => {
        if (principal === "device-auth") return { ownerId: "owner", deviceId: "native-1" };
        return principal === "owner" ? { ownerId: "owner" } : null;
      },
      allowsScope: () => true,
      allowsAgent: ({ ownerId, agentId, permissionId, tool }) =>
        permission &&
        ownerId === "owner" &&
        agentId === "original-agent" &&
        permissionId === "original-permission" &&
        tool === "clipboard.write",
    },
  });
  const device = (operation: string, input: Record<string, unknown> = {}, lane = "mutate") =>
    f.call("device-tools", operation, input, lane, "device-auth");
  try {
    expect(
      (
        await device("register", {
          name: "Trusted fixture",
          platform: "macos",
          capabilities: ["clipboard.write"],
        })
      ).payload.error,
    ).toBeUndefined();
    expect((await device("connect")).payload.error).toBeUndefined();
    const request = {
      requestId: "native-effect",
      agentId: "original-agent",
      permissionId: "original-permission",
      deadline: Date.now() + 60000,
      call: {
        tool: "clipboard.write",
        args: { text: "original approved text" },
      },
    };
    expect(
      (
        await f.call("device-tools", "enqueue", {
          ...request,
          permissionId: "forged",
        })
      ).payload.error,
    ).toBeDefined();
    expect((await f.call("device-tools", "enqueue", request)).payload.error).toBeUndefined();
    expect((await device("claim")).payload.result).toBeNull();
    const confirmation = (await device("nextConfirmation")).payload.result as {
      revision: number;
      confirmationId: string;
    };
    expect(
      (
        await device("confirm", {
          requestId: request.requestId,
          revision: confirmation.revision,
          confirmationId: confirmation.confirmationId,
          allow: true,
        })
      ).payload.error,
    ).toBeUndefined();
    const claim = (await device("claim")).payload.result as {
      revision: number;
      claimId: string;
    };
    // Deterministic device executor persists a fixture file, not a claim of OS clipboard acceptance.
    await writeFile(join(f.root, "device-clipboard-fixture"), request.call.args.text);
    const receipt = {
      resultId: "native-result",
      requestId: request.requestId,
      revision: claim.revision,
      claimId: claim.claimId,
      status: "succeeded",
      output: { written: true },
    };
    const result = await device("receipt", receipt);
    expect(result.payload.error).toBeUndefined();
    expect((await device("receipt", receipt)).payload.result).toEqual(result.payload.result);
    expect((await device("claim")).payload.result).toBeNull();
    expect(await readFile(join(f.root, "device-clipboard-fixture"), "utf8")).toBe(
      "original approved text",
    );
    permission = false;
    expect(
      (
        await f.call("device-tools", "enqueue", {
          ...request,
          requestId: "revoked",
        })
      ).payload.error,
    ).toBeDefined();
  } finally {
    await f.close();
  }
});
