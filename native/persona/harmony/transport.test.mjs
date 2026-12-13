import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { readFile, writeFile, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
const require = createRequire(import.meta.url);
const ts = require("typescript");
const { WebSocket } = require("ws");
function moduleURL(file, imports = {}) {
  const result = ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
    reportDiagnostics: true,
  });
  assert.deepEqual(result.diagnostics, []);
  let code = result.outputText;
  for (const [specifier, url] of Object.entries(imports))
    code = code.replaceAll(`'${specifier}'`, `'${url}'`).replaceAll(`"${specifier}"`, `"${url}"`);
  return "data:text/javascript;base64," + Buffer.from(code).toString("base64");
}
const nativeURL = moduleURL("entry/src/main/ets/client/NativeSession.ts");
const { NativeSessionClient } = await import(nativeURL);
const { EnrolledTransport, validateHost, profileKey } = await import(
  moduleURL("entry/src/main/ets/client/EnrolledTransport.ts", { "./NativeSession": nativeURL })
);
function socketFactory() {
  let socket;
  return {
    async open(url, frame, closed) {
      socket = new WebSocket(url);
      socket.on("message", (raw) => frame(raw.toString()));
      socket.on("close", closed);
      await once(socket, "open");
    },
    send(text) {
      return new Promise((resolve, reject) =>
        socket.send(text, (e) => {
          if (e) {
            reject(e);
            return;
          }
          resolve();
        }),
      );
    },
    close() {
      socket?.close();
    },
  };
}
async function fixture() {
  const child = spawn(
    "node",
    ["--import", "tsx", new URL("../apple/Fixtures/server.mjs", import.meta.url).pathname],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const [bytes] = await once(child.stdout, "data");
  const profile = {
    id: "host",
    ownerID: "owner",
    serverID: "server",
    endpoint: bytes.toString().trim(),
    clientID: "native",
    name: "Fixture",
  };
  const directory = mkdtempSync(path.join(tmpdir(), "paseo-harmony-ws-"));
  const stores = new Map();
  function store(name) {
    if (stores.has(name)) return stores.get(name);
    const file = path.join(directory, encodeURIComponent(name));
    const value = {
      async read() {
        try {
          return await readFile(file, "utf8");
        } catch (e) {
          if (e.code === "ENOENT") return undefined;
          throw e;
        }
      },
      async write(raw) {
        await writeFile(file + ".new", raw, { mode: 0o600 });
        await rename(file + ".new", file);
      },
    };
    stores.set(name, value);
    return value;
  }
  let id = 0;
  return {
    profile,
    store,
    open: (
      credential = { kind: "localCredential", token: "fixture-token" },
      timeout = 1000,
      selected = profile,
    ) =>
      EnrolledTransport.open(
        selected,
        credential,
        store("transport"),
        socketFactory,
        () => "request-" + ++id,
        timeout,
      ),
    async cleanup() {
      child.kill();
      await once(child, "exit");
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
test("real socket original admission/message/todo/seen/approval, persisted outbox and reconnect", async () => {
  const f = await fixture();
  try {
    let transport = await f.open();
    await transport.connect();
    const journal = f.store("session");
    let client = await NativeSessionClient.open(transport, journal);
    const [row] = await client.list();
    const key = row.key;
    await client.load(key);
    for (const kind of ["message", "todo", "seen"])
      await client.enqueue({
        id: kind,
        key,
        kind,
        text: "content",
        revision: 1,
        expiresAt: Date.now() + 60000,
      });
    await client.flush();
    assert.ok(client.entries.every((e) => e.state === "acknowledged"));
    const projection = await client.load(key);
    assert.equal(projection.messages.at(-1).text, "fixture answer");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(transport.approvals.length, 1);
    await transport.approve(key, "approval", true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(transport.approvals.length, 0);
    transport.disconnect();
    transport = await f.open();
    client = await NativeSessionClient.open(transport, journal);
    assert.deepEqual(client.selectedKey, key);
    assert.ok(client.entries.every((e) => e.state === "acknowledged"));
    await client.enqueue({
      id: "offline",
      key,
      kind: "message",
      text: "later",
      revision: 1,
      expiresAt: Date.now() + 60000,
    });
    await client.flush();
    assert.equal(client.entries.at(-1).state, "pending");
    await transport.connect();
    await client.flush();
    assert.equal(client.entries.at(-1).state, "acknowledged");
    transport.disconnect();
  } finally {
    await f.cleanup();
  }
});
test("late/wrong/reused responses and disconnect cannot settle a new request", async () => {
  const f = await fixture();
  try {
    const transport = await f.open(undefined, 100);
    await transport.connect();
    await assert.rejects(
      transport.persona("query", "personal-tasks", "listTodos", { fixture: "wrong" }),
      (e) => e.code === "conflict",
    );
    await assert.rejects(
      transport.persona(
        "query",
        "personal-tasks",
        "listTodos",
        { fixture: "late" },
        false,
        "retired",
      ),
      (e) => e.code === "timeout",
    );
    await assert.rejects(
      transport.persona("query", "personal-tasks", "listTodos", {}, false, "retired"),
      (e) => e.code === "conflict",
    );
    const pending = transport.persona("query", "personal-tasks", "listTodos", {
      fixture: "pending",
    });
    transport.disconnect();
    await assert.rejects(pending, (e) => e.code === "unavailable");
    await transport.connect();
    await new Promise((r) => setTimeout(r, 350));
    assert.deepEqual(await transport.persona("query", "personal-tasks", "listTodos", {}), []);
    transport.disconnect();
  } finally {
    await f.cleanup();
  }
});
test("no default authorization, missing/bad credential, revoked permissions and pinned host isolation", async () => {
  const f = await fixture();
  try {
    await assert.rejects(
      f.open({ kind: "localCredential", token: "" }),
      (e) => e.code === "permission_denied",
    );
    const rejected = await f.open({ kind: "localCredential", token: "bad" });
    await assert.rejects(rejected.connect());
    assert.equal(rejected.connected, false);
    const transport = await f.open();
    assert.equal(transport.authorized("session.read"), false);
    await transport.connect();
    await assert.rejects(
      transport.persona("query", "personal-tasks", "listTodos", { fixture: "revoke" }),
      (e) => e.code === "permission_denied",
    );
    transport.disconnect();
    const reopened = await f.open();
    assert.equal(reopened.authorized("session.read"), false);
    await assert.rejects(
      f.open(undefined, 1000, { ...f.profile, serverID: "other" }),
      (e) => e.code === "permission_denied",
    );
    assert.notEqual(profileKey(f.profile), profileKey({ ...f.profile, serverID: "other" }));
    for (const endpoint of [
      "ws://remote/ws",
      "wss://u:secret@host/ws",
      "wss://host/ws?token=secret",
    ])
      assert.throws(() => validateHost({ ...f.profile, endpoint }));
  } finally {
    await f.cleanup();
  }
});
