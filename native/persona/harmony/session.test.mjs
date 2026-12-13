import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { readFile, open, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { test } from "node:test";
const require = createRequire(import.meta.url);
const ts = require("typescript");
const source = readFileSync(
  new URL("entry/src/main/ets/client/NativeSession.ts", import.meta.url),
  "utf8",
);
const result = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
  reportDiagnostics: true,
});
assert.deepEqual(result.diagnostics, []);
const { NativeSessionClient } = await import(
  "data:text/javascript;base64," + Buffer.from(result.outputText).toString("base64")
);
const key = { ownerID: "owner", serverID: "server", sessionID: "agent" };
function fixture() {
  const directory = mkdtempSync(path.join(tmpdir(), "paseo-native-"));
  const file = path.join(directory, "journal.json");
  const store = {
    async read() {
      return existsSync(file) ? readFile(file, "utf8") : undefined;
    },
    async write(value) {
      const handle = await open(file + ".new", "w", 0o600);
      try {
        await handle.writeFile(value);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(file + ".new", file);
      const parent = await open(directory, "r");
      try {
        await parent.sync();
      } finally {
        await parent.close();
      }
    },
  };
  const parent = {
    ownerID: "owner",
    connected: false,
    allowed: true,
    calls: [],
    wrong: false,
    authorized() {
      return this.allowed;
    },
    async sessions() {
      return [
        {
          key,
          revision: 1,
          title: "Paseo",
          messages: [],
          summary: "Summary",
          updatedAt: Date.now(),
        },
      ];
    },
    async projection(k) {
      return {
        key: k,
        revision: 2,
        title: "Paseo",
        messages: [{ id: "answer", role: "assistant", text: "Hello" }],
        summary: "Summary",
        updatedAt: Date.now(),
      };
    },
    async perform(action) {
      this.calls.push(action);
      return { action, revision: action.revision + (this.wrong ? 1 : 0) };
    },
  };
  return { store, parent, cleanup: () => rmSync(directory, { recursive: true }) };
}
test("offline message/seen/todo survive real file reopen, selection restores and exact ACK drains", async () => {
  const f = fixture();
  try {
    let client = await NativeSessionClient.open(f.parent, f.store);
    await client.restore(key);
    for (const kind of ["message", "seen", "todo"])
      await client.enqueue({
        id: kind,
        key,
        kind,
        text: "content",
        revision: 1,
        expiresAt: Date.now() + 60000,
      });
    client = await NativeSessionClient.open(f.parent, f.store);
    assert.deepEqual(client.selectedKey, key);
    assert.equal(client.entries.length, 3);
    await client.flush();
    assert.equal(f.parent.calls.length, 0);
    f.parent.connected = true;
    await client.flush();
    assert.equal(f.parent.calls.length, 3);
    assert.ok(client.entries.every((e) => e.state === "acknowledged"));
    await assert.rejects(
      client.enqueue({ ...client.entries[0].action, text: "replay" }),
      (e) => e.code === "conflict",
    );
  } finally {
    f.cleanup();
  }
});
test("uncertain dispatch is not replayed, exact later ACK resolves after restart", async () => {
  const f = fixture();
  try {
    let client = await NativeSessionClient.open(f.parent, f.store);
    f.parent.connected = true;
    f.parent.wrong = true;
    const action = {
      id: "lost",
      key,
      kind: "message",
      text: "send once",
      revision: 2,
      expiresAt: Date.now() + 60000,
    };
    await client.enqueue(action);
    await assert.rejects(client.flush(), (e) => e.code === "conflict");
    client = await NativeSessionClient.open(f.parent, f.store);
    assert.equal(client.entries[0].state, "unknown");
    f.parent.wrong = false;
    await client.flush();
    assert.equal(f.parent.calls.length, 1);
    await client.acknowledge({ action, revision: 2 });
    assert.equal(client.entries[0].state, "acknowledged");
  } finally {
    f.cleanup();
  }
});
test("expiry tombstones, owner, corruption and revocation fail closed", async () => {
  const f = fixture();
  try {
    const client = await NativeSessionClient.open(f.parent, f.store);
    const action = { id: "expired", key, kind: "todo", text: "old", revision: 1, expiresAt: 1 };
    await client.enqueue(action);
    await client.flush();
    assert.equal(client.entries[0].state, "expired");
    await assert.rejects(client.enqueue(action), (e) => e.code === "conflict");
    await assert.rejects(
      client.restore({ ...key, ownerID: "alien" }),
      (e) => e.code === "permission_denied",
    );
    client.revoke();
    await assert.rejects(client.restore(key), (e) => e.code === "permission_denied");
    await assert.rejects(
      NativeSessionClient.open({ ...f.parent, ownerID: "alien" }, f.store),
      (e) => e.code === "permission_denied",
    );
    await f.store.write("{broken");
    await assert.rejects(NativeSessionClient.open(f.parent, f.store));
  } finally {
    f.cleanup();
  }
});
test("projection correlation, cached restoration and parallel enqueue keep state", async () => {
  const f = fixture();
  try {
    const client = await NativeSessionClient.open(f.parent, f.store);
    f.parent.connected = true;
    await client.load(key);
    f.parent.connected = false;
    const reopened = await NativeSessionClient.open(f.parent, f.store);
    assert.equal((await reopened.load(key)).messages[0].text, "Hello");
    await Promise.all(
      Array.from({ length: 20 }, (_, n) =>
        reopened.enqueue({
          id: "parallel-" + n,
          key,
          kind: "seen",
          text: "2",
          revision: 1,
          expiresAt: Date.now() + 60000,
        }),
      ),
    );
    assert.equal(reopened.entries.length, 20);
    f.parent.connected = true;
    f.parent.projection = async () => ({
      key: { ...key, sessionID: "other" },
      revision: 1,
      messages: [],
      title: "",
      summary: "",
      updatedAt: Date.now(),
    });
    await assert.rejects(reopened.load(key), (e) => e.code === "conflict");
  } finally {
    f.cleanup();
  }
});
test("durable write failure precedes any network side effect", async () => {
  const f = fixture();
  try {
    let fail = false;
    const original = f.store.write;
    f.store.write = async (value) => {
      if (fail) throw Error("disk full");
      await original(value);
    };
    const client = await NativeSessionClient.open(f.parent, f.store);
    await client.enqueue({
      id: "safe",
      key,
      kind: "message",
      text: "do not lose",
      revision: 1,
      expiresAt: Date.now() + 60000,
    });
    fail = true;
    f.parent.connected = true;
    await assert.rejects(client.flush(), /disk full/);
    assert.equal(f.parent.calls.length, 0);
  } finally {
    f.cleanup();
  }
});
test("an exact ACK for another action cannot acknowledge this dispatch", async () => {
  const f = fixture();
  try {
    const client = await NativeSessionClient.open(f.parent, f.store);
    f.parent.connected = true;
    const first = {
      id: "first",
      key,
      kind: "message",
      text: "first",
      revision: 1,
      expiresAt: Date.now() + 60000,
    };
    await client.enqueue(first);
    await client.flush();
    await client.enqueue({ ...first, id: "second", text: "second" });
    f.parent.perform = async () => ({ action: first, revision: 1 });
    await assert.rejects(client.flush(), (e) => e.code === "conflict");
    assert.equal(client.entries[0].state, "acknowledged");
    assert.equal(client.entries[1].state, "unknown");
  } finally {
    f.cleanup();
  }
});
test("two native clients sharing one store do not overwrite or double-dispatch", async () => {
  const f = fixture();
  try {
    const [a, b] = await Promise.all([
      NativeSessionClient.open(f.parent, f.store),
      NativeSessionClient.open(f.parent, f.store),
    ]);
    await Promise.all([
      a.enqueue({
        id: "a",
        key,
        kind: "message",
        text: "one",
        revision: 1,
        expiresAt: Date.now() + 60000,
      }),
      b.enqueue({
        id: "b",
        key,
        kind: "todo",
        text: "two",
        revision: 1,
        expiresAt: Date.now() + 60000,
      }),
    ]);
    f.parent.connected = true;
    const results = await Promise.allSettled([a.flush(), b.flush()]);
    for (const outcome of results)
      if (outcome.status === "rejected") assert.equal(outcome.reason.code, "conflict");
    const reopened = await NativeSessionClient.open(f.parent, f.store);
    await reopened.flush();
    assert.equal(f.parent.calls.length, 2);
    assert.equal(new Set(f.parent.calls.map((action) => action.id)).size, 2);
    assert.ok(reopened.entries.every((e) => e.state === "acknowledged"));
  } finally {
    f.cleanup();
  }
});
