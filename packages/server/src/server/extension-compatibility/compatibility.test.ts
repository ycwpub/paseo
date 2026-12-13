import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, writeFile, readFile, symlink, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { generateKeyPairSync, sign } from "node:crypto";
import pino from "pino";
import { openDaemonDatabase } from "../database/index.js";
import { ExtensionAuthority } from "./authority.js";
import { ExtensionMarket, ExtensionSchemaModule, digest } from "./market.js";
import { ExtensionProcess } from "./process.js";
import {
  ExtensionManifestSchema,
  ExtensionViewSchema,
} from "../../../../protocol/src/extension-compatibility.js";

const cleanup: Array<() => Promise<unknown> | void> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) await close();
});
const manifest = (version = "1.0.0") =>
  ExtensionManifestSchema.parse({
    protocol: 1,
    id: "demo",
    version,
    command: ["node", "main.js"],
    contributes: [{ point: "ui", id: "panel", version: 1, methods: ["ui.view"] }],
    dependencies: {},
  });
async function fixture() {
  return mkdtemp(path.join(tmpdir(), "paseo-extension-test-"));
}

describe("restricted extension compatibility", () => {
  it("rejects unknown/versioned contributions and unsafe UI", async () => {
    expect(() =>
      ExtensionManifestSchema.parse({
        ...manifest(),
        contributes: [{ point: "unknown", id: "x", version: 1, methods: [] }],
      }),
    ).toThrow();
    await expect(
      new ExtensionAuthority().issue({
        manifest: {
          ...manifest(),
          contributes: [{ ...manifest().contributes[0]!, version: 16 }],
        },
        principal: "alice",
        runId: "run",
        files: [],
        network: [],
      }),
    ).rejects.toThrow();
    expect(ExtensionViewSchema.safeParse({ kind: "text", html: "<script>" }).success).toBe(false);
    expect(
      ExtensionViewSchema.safeParse({
        kind: "column",
        children: [
          {
            kind: "button",
            text: "Go",
            action: { contribution: "ui:panel", method: "ui.view" },
          },
        ],
      }).success,
    ).toBe(true);
  });
  it("pins file descriptors, denies escapes/cross contribution/principal and revokes live I/O", async () => {
    const root = await fixture();
    const file = path.join(root, "note");
    await writeFile(file, "before");
    const authority = new ExtensionAuthority();
    cleanup.push(() => authority.close());
    const token = await authority.issue({
      manifest: manifest(),
      principal: "alice",
      runId: "run",
      files: [{ root, path: "note", contribution: "ui:panel", write: true }],
      network: [],
    });
    const context = {
      token,
      principal: "alice",
      runId: "run",
      contribution: "ui:panel",
    };
    expect(await authority.read(context, "note")).toBe("before");
    await authority.write(context, "note", "after");
    expect(await readFile(file, "utf8")).toBe("after");
    await expect(authority.read({ ...context, principal: "bob" }, "note")).rejects.toThrow(
      /denied/i,
    );
    await expect(authority.read({ ...context, contribution: "ui:other" }, "note")).rejects.toThrow(
      /denied/i,
    );
    await expect(authority.read(context, "../note")).rejects.toThrow(/denied/i);
    await symlink("/etc/passwd", path.join(root, "escape"));
    await expect(
      authority.issue({
        manifest: manifest(),
        principal: "alice",
        runId: "other",
        files: [{ root, path: "escape", contribution: "ui:panel", write: false }],
        network: [],
      }),
    ).rejects.toThrow();
    authority.revoke(token);
    await expect(authority.write(context, "note", "bad")).rejects.toThrow(/denied/i);
    expect(
      authority.audit().some((v) => v.event === "revoke" && !JSON.stringify(v).includes(token)),
    ).toBe(true);
  });
  it("denies ungranted and private network destinations", async () => {
    const authority = new ExtensionAuthority();
    cleanup.push(() => authority.close());
    const token = await authority.issue({
      manifest: manifest(),
      principal: "alice",
      runId: "run",
      files: [],
      network: [
        {
          contribution: "ui:panel",
          origin: "https://127.0.0.1",
          methods: ["GET"],
        },
      ],
    });
    const context = {
      token,
      principal: "alice",
      runId: "run",
      contribution: "ui:panel",
    };
    await expect(authority.fetch(context, "https://example.com", "GET")).rejects.toThrow(/denied/i);
    await expect(authority.fetch(context, "https://127.0.0.1", "GET")).rejects.toThrow(
      /private|denied/i,
    );
  });
  it("verifies exact signed catalog, digest and preview trust; retains data on rollback", async () => {
    const root = await fixture();
    const db = openDaemonDatabase({
      path: path.join(root, "state.sqlite"),
      modules: [ExtensionSchemaModule],
      logger: pino({ level: "silent" }),
    });
    cleanup.push(() => db.close());
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const artifact = Buffer.from(
      JSON.stringify({
        format: 1,
        files: {
          "main.js": Buffer.from("console.log('extension')").toString("base64"),
        },
      }),
    );
    const market = new ExtensionMarket({
      database: db,
      root: path.join(root, "packages"),
      keys: { current: publicKey },
      fetch: async () => artifact,
    });
    const bytes = Buffer.from(
      JSON.stringify({
        revision: "r1",
        packages: [
          {
            manifest: manifest(),
            source: {
              kind: "https",
              url: "https://example.com/package",
              digest: digest(artifact),
            },
          },
        ],
      }),
    );
    await expect(
      market.preview({
        bytes,
        signature: Buffer.alloc(64),
        keyId: "current",
        packageId: "demo",
      }),
    ).rejects.toThrow(/signature/i);
    const preview = await market.preview({
      bytes,
      signature: sign(null, bytes, privateKey),
      keyId: "current",
      packageId: "demo",
    });
    await market.commit(preview.id);
    await mkdir(path.join(root, "packages", "demo", "data"), {
      recursive: true,
    });
    await writeFile(path.join(root, "packages", "demo", "data", "user"), "keep");
    market.setKeys({ retired: publicKey });
    await expect(market.commit(preview.id)).rejects.toThrow(/trust|preview/i);
    market.setKeys({ current: publicKey });
    const second = Buffer.from(
      JSON.stringify({
        revision: "r2",
        packages: [
          {
            manifest: manifest("2.0.0"),
            source: {
              kind: "https",
              url: "https://example.com/package",
              digest: digest(artifact),
            },
          },
        ],
      }),
    );
    await market.commit(
      (
        await market.preview({
          bytes: second,
          signature: sign(null, second, privateKey),
          keyId: "current",
          packageId: "demo",
        })
      ).id,
    );
    expect(market.installed("demo")?.version).toBe("2.0.0");
    await market.rollback("demo", "1.0.0");
    expect(market.installed("demo")?.version).toBe("1.0.0");
    expect(await readFile(path.join(root, "packages", "demo", "data", "user"), "utf8")).toBe(
      "keep",
    );
  });
  it("runs a real JSON-RPC child, concurrent calls, cancellation and OS write denial", async () => {
    const root = await fixture();
    const script = path.join(root, "child.cjs");
    const outside = path.join(root, "forbidden");
    await writeFile(
      script,
      `const readline=require('node:readline'); const fs=require('node:fs'); readline.createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l); if(m.id===undefined)return; let result=m.params; if(m.method==='initialize')result={protocol:1,id:'demo',version:'1.0.0'}; if(m.method==='ui.view'){try{fs.writeFileSync(${JSON.stringify(
        outside,
      )},'escape');result='escaped'}catch{result='denied'}} if(m.method==='ui.wait')return; process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n')});`,
    );
    const host = new ExtensionProcess({
      manifest: manifest(),
      executable: process.execPath,
      args: [script],
      readPaths: [root],
      timeoutMs: 1000,
    });
    cleanup.push(() => host.close());
    await host.start();
    expect(await host.call("ui.view", {})).toBe("denied");
    expect(
      await Promise.all([host.call("ui.echo", { n: 1 }), host.call("ui.echo", { n: 2 })]),
    ).toEqual([{ n: 1 }, { n: 2 }]);
    const abort = new AbortController();
    const pending = host.call("ui.wait", {}, abort.signal);
    abort.abort();
    await expect(pending).rejects.toThrow(/cancel/i);
    await expect(readFile(outside)).rejects.toThrow();
  });
});
