import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import pino from "pino";
import { expect, test } from "vitest";
import { openDaemonDatabase } from "../database/index.js";
import { PersonaParityRuntime, personaParitySchemas } from "./runtime.js";
import { configuredNativeHistory } from "./provider-history.js";
import { MeshContinuation } from "../execution-mesh/continuation.js";
import { daemonPasswordPake } from "./password-pake-effects.js";

test("configured native DSH histories and actual SDK preparation cross the RPC envelope", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "persona-extended-"));
  const database = openDaemonDatabase({
    path: path.join(root, "daemon.db"),
    modules: personaParitySchemas,
    logger: pino({ level: "silent" }),
  });
  writeFileSync(
    path.join(root, "dsh.json"),
    JSON.stringify({
      header: { id: "native" },
      events: [
        {
          seq: 0,
          type: "user/message",
          time: 100,
          data: { source: { kind: "user" }, content: [{ type: "text", text: "native fact" }] },
        },
      ],
    }),
  );
  const runtime = new PersonaParityRuntime({
    root,
    database,
    nativeHistory: (authority) =>
      configuredNativeHistory(
        [{ kind: "dsh", root, sessionId: "native", file: "dsh.json" }],
        authority,
      ),
  });
  try {
    const history = await runtime.dispatch(
      {
        type: "persona.query.request",
        payload: {
          requestId: "native",
          module: "execution-mesh",
          operation: "nativeHistory",
          input: {
            adapter: "dsh",
            sessionId: "native",
            query: { since: 0, until: 1000, limit: 10 },
          },
        },
      },
      { principalId: "owner", allows: () => true },
    );
    expect(history.payload.result).toMatchObject({ items: [{ text: "native fact" }] });
    const sdk = await runtime.dispatch(
      {
        type: "persona.query.request",
        payload: {
          requestId: "sdk",
          module: "extension-compatibility",
          operation: "prepareSdk",
          input: {
            manifest: {
              manifest_version: 1,
              id: "fixture",
              name: "Fixture",
              version: "1.0.0",
              engines: { extension_protocol: 1 },
              runtime: { command: "node", args: ["fixture.cjs"] },
            },
            platform: "darwin-arm64",
          },
        },
      },
      { principalId: "owner", allows: () => true },
    );
    expect(sdk.payload.error).toBeUndefined();
    const files = (
      sdk.payload.result as { files: { path: string; bytesBase64: string; sha256: string }[] }
    ).files;
    for (const file of files) {
      const bytes = Buffer.from(file.bytesBase64, "base64");
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(file.sha256);
      writeFileSync(path.join(root, file.path), bytes);
    }
    const child = await promisify(execFile)(process.execPath, [
      "-e",
      "const sdk=require(process.argv[1]);process.stdout.write(typeof sdk.servePersonaProgram)",
      path.join(root, "sdk.cjs"),
    ]);
    expect(child.stdout).toBe("function");
  } finally {
    await runtime.close();
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("mesh continuation preserves the peer across resume and closes on owner revocation", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "persona-continuation-"));
  const database = openDaemonDatabase({
    path: path.join(root, "daemon.db"),
    modules: personaParitySchemas,
    logger: pino({ level: "silent" }),
  });
  const pin = "sha256:" + "a".repeat(64);
  let forwards = 0,
    closed = 0,
    live = true;
  const runtime = new PersonaParityRuntime({
    root,
    database,
    meshContinuation: () =>
      new MeshContinuation({
        nodeId: "node",
        principal: "owner",
        pin,
        sessionId: "peer",
        choosePath: () => ({ nodeId: "node", pin }) as never,
        authorizeForward: () => {
          if (!live) throw new Error("revoked");
        },
        port: {
          open: async () => ({
            nodeId: "node",
            pin,
            close: async () => {
              closed++;
            },
            resume: async (frame) => ({ ...frame, accepted: true, nodeId: "node", pin }),
            forward: async () => {
              forwards++;
              return { original: true };
            },
          }),
          reset: async () => ({ sessionId: "fresh", cursor: 0 }),
        },
      }),
  });
  const call = (operation: string, input = {}) =>
    runtime.dispatch(
      {
        type: "persona.mutate.request",
        payload: {
          requestId: "connection",
          module: "execution-mesh",
          operation,
          input: { connectionId: "connection", ...input },
        },
      },
      { principalId: "owner", allows: () => live },
    );
  try {
    const opened = await call("connection.open");
    expect(opened.payload.error).toBeUndefined();
    expect(opened.payload.result).toEqual({ state: "connected" });
    const frame = { operationId: "one", group: "group", term: 1, route: ["node"], payload: {} };
    await call("connection.forward", { frame });
    expect(forwards).toBe(1);
    expect((await call("connection.lost", { cursor: 0 })).payload.result).toEqual({
      state: "suspended",
    });
    expect((await call("connection.recover")).payload.result).toEqual({ state: "connected" });
    expect(forwards).toBe(1);
    live = false;
    expect((await call("connection.forward", { frame })).payload.error?.code).toBe("FORBIDDEN");
    expect(closed).toBeGreaterThanOrEqual(2);
  } finally {
    await runtime.close();
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("optional PAKE module verifies the real pinned library and executable bytes", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "persona-pake-binary-")),
    executable = path.join(root, "pake");
  try {
    await promisify(execFile)("go", ["build", "-o", executable, "."], {
      cwd: path.resolve("src/server/persona-parity/passwordpake"),
      timeout: 60000,
    });
    const config = {
      executable,
      sha256: createHash("sha256")
        .update(await readFile(executable))
        .digest("hex"),
      hubId: "hub",
      pin: "sha256:" + "a".repeat(64),
      credentials: {},
    };
    const binding = await daemonPasswordPake({
      PASEO_PERSONA_PAKE_CONFIG_JSON: JSON.stringify(config),
    });
    expect(binding?.port.library).toBe("github.com/bytemare/opaque@v0.18.0");
    await expect(
      daemonPasswordPake({
        PASEO_PERSONA_PAKE_CONFIG_JSON: JSON.stringify({ ...config, sha256: "b".repeat(64) }),
      }),
    ).rejects.toThrow(/changed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 65000);
