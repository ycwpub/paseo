import { afterEach, expect, it } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { ExtensionProcess } from "./process.js";
import { ExtensionCompatibilityService } from "./service.js";
import { ExtensionManifestSchema } from "../../../../protocol/src/extension-compatibility.js";
import { importPersonaManifest } from "./persona.js";
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) await close();
});
it.each(["invalid-params", "invalid-result", "valid"])(
  "validates reverse Persona capability %s in a real process",
  async (scenario) => {
    const { root, script } = await fixture(
      `if(m.method==='secrets.resolve'){global.original=m.id;send({id:'host-1',method:'host.call',params:{contribution:'secret_providers:secret',method:'secrets.resolve',params:{reference:${scenario === "invalid-params" ? "5" : "'ref'"},purpose:{kind:'extension',id:'demo'}}}});}else if(m.id==='host-1')send({id:global.original,result:m.error?{value:'denied'}:m.result});`,
    );
    const imported = importPersonaManifest(
      {
        manifest_version: 1,
        id: "demo",
        name: "Demo",
        version: "1.0.0",
        engines: { extension_protocol: 1 },
        runtime: { command: "child.cjs" },
        contributes: { secret_providers: [{ id: "secret", name: "Secret", schemes: ["secret"] }] },
      },
      "darwin-arm64",
      {},
    );
    let calls = 0;
    const service = new ExtensionCompatibilityService({
      "secrets.resolve": async (_context, params) => {
        calls++;
        expect(params).toMatchObject({ contribution: "secret", reference: "ref" });
        return { value: scenario === "invalid-result" ? 5 : "ok" };
      },
    });
    cleanup.push(() => service.close());
    await service.start({
      runId: "run",
      principal: "alice",
      manifest: imported.manifest,
      persona: imported.original,
      executable: process.execPath,
      args: [script],
      packageRoot: root,
      files: [],
      network: [],
    });
    expect(
      await service.call("run", "alice", "secret_providers:secret", "secrets.resolve", {
        reference: "ref",
        purpose: { kind: "extension", id: "demo" },
      }),
    ).toEqual({ value: scenario === "valid" ? "ok" : "denied" });
    expect(calls).toBe(scenario === "invalid-params" ? 0 : 1);
  },
);
it("does not spawn a child after a concurrent close during startup", async () => {
  const { root, script } = await fixture("");
  const host = new ExtensionProcess({
    manifest,
    executable: process.execPath,
    args: [script],
    readPaths: [root],
  });
  cleanup.push(() => host.close());
  const pending = host.start();
  const rejected = expect(pending).rejects.toThrow(/closed/i);
  await host.close();
  await rejected;
  await expect(host.call("initialize", {})).rejects.toThrow(/ready/i);
});
it("disposes late preparation exactly once and rejects duplicate startup before spawning", async () => {
  const { root, script } = await fixture("");
  let release!: (value: { dispose: () => Promise<void> }) => void;
  let disposals = 0;
  const preparing = new Promise<{ dispose: () => Promise<void> }>((resolve) => {
    release = resolve;
  });
  const host = new ExtensionProcess({
    manifest,
    executable: process.execPath,
    args: [script],
    readPaths: [root],
    prepare: () => preparing,
  });
  const pending = host.start();
  const rejected = expect(pending).rejects.toThrow(/closed/);
  await expect(host.start()).rejects.toThrow(/started/);
  await host.close();
  release({
    dispose: async () => {
      disposals++;
    },
  });
  await rejected;
  await host.close();
  expect(disposals).toBe(1);
});
it("enforces the original negotiated contribution subset in a real Persona process", async () => {
  const { root, script } = await fixture("");
  await writeFile(
    script,
    `const rl=require('node:readline');rl.createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);process.stdout.write(JSON.stringify({id:m.id,result:{protocol:1,id:'demo',version:'1.0.0',contributes:{ui:[]}}})+'\\n');});`,
  );
  const host = new ExtensionProcess({
    manifest,
    executable: process.execPath,
    args: [script],
    readPaths: [root],
    dialect: "persona",
  });
  cleanup.push(() => host.close());
  await host.start();
  expect(() => host.assertContribution("ui:panel")).toThrow(/negotiated/);
});
it("admits exactly one concurrent start for a run identity and revokes the loser grant", async () => {
  const { root, script } = await fixture("");
  const service = new ExtensionCompatibilityService();
  cleanup.push(() => service.close());
  const input = {
    runId: "race",
    principal: "alice",
    manifest,
    executable: process.execPath,
    args: [script],
    packageRoot: root,
    files: [],
    network: [],
  };
  const result = await Promise.allSettled([service.start(input), service.start(input)]);
  expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(service.authority.audit().filter((r) => r.event === "revoke")).toHaveLength(1);
});
it("runs a real Python JSON-RPC process without granting direct host files or sockets", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-python-spi-"));
  const script = path.join(root, "extension.py");
  await writeFile(
    script,
    `import json,sys,socket
for line in sys.stdin:
    message=json.loads(line)
    if 'id' not in message: continue
    result={'protocol':1,'id':'demo','version':'1.0.0'}
    if message['method'] != 'initialize':
        result={'file':'denied','socket':'denied'}
        try:
            open('/etc/passwd').read()
            result['file']='escaped'
        except OSError: pass
        try:
            s=socket.socket(); s.bind(('127.0.0.1',0)); s.close()
            result['socket']='escaped'
        except OSError: pass
    print(json.dumps({'jsonrpc':'2.0','id':message['id'],'result':result}),flush=True)
`,
  );
  const executable =
    process.platform === "darwin"
      ? execFileSync("/usr/bin/xcrun", ["--find", "python3"]).toString().trim()
      : "/usr/bin/python3";
  const readPaths =
    process.platform === "darwin" ? [root, "/Library/Developer/CommandLineTools"] : [root];
  const host = new ExtensionProcess({ manifest, executable, args: [script], readPaths });
  cleanup.push(() => host.close());
  await host.start();
  expect(await host.call("ui.view", {})).toEqual({ file: "denied", socket: "denied" });
});
const manifest = ExtensionManifestSchema.parse({
  protocol: 1,
  id: "demo",
  version: "1.0.0",
  command: ["node", "child.cjs"],
  contributes: [{ point: "ui", id: "panel", version: 1, methods: ["ui.view", "ui.wait"] }],
  dependencies: {},
});
async function fixture(body: string) {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-spi-test-"));
  const script = path.join(root, "child.cjs");
  await writeFile(
    script,
    `const readline=require('node:readline'); const send=m=>process.stdout.write(JSON.stringify(m)+'\\n'); readline.createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l); if(m.method==='initialize'){send({jsonrpc:'2.0',id:m.id,result:{protocol:1,id:'demo',version:'1.0.0'}});return;} ${body} });`,
  );
  return { root, script };
}
it("brokers reverse JSON-RPC file operations and rejects ungranted paths", async () => {
  const { root, script } = await fixture(
    `if(m.method==='ui.view'){global.original=m.id;send({jsonrpc:'2.0',id:'host-1',method:'host.file_read',params:{contribution:'ui:panel',path:m.params.params.path}})} else if(m.id==='host-1') send({jsonrpc:'2.0',id:global.original,result:m.error?'denied':{kind:'text',text:m.result}});`,
  );
  await writeFile(path.join(root, "note"), "brokered");
  const service = new ExtensionCompatibilityService();
  cleanup.push(() => service.close());
  await service.start({
    runId: "run",
    principal: "alice",
    manifest,
    executable: process.execPath,
    args: [script],
    packageRoot: root,
    files: [{ root, path: "note", contribution: "ui:panel", write: false }],
    network: [],
  });
  expect(await service.call("run", "alice", "ui:panel", "ui.view", { path: "note" })).toEqual({
    kind: "text",
    text: "brokered",
  });
  await expect(
    service.call("run", "alice", "ui:panel", "ui.view", { path: "../note" }),
  ).rejects.toThrow();
  await expect(service.call("run", "bob", "ui:panel", "ui.view", { path: "note" })).rejects.toThrow(
    /principal/i,
  );
});
it("aborts host operations on revoke and settles the actual child before stop returns", async () => {
  const { root, script } = await fixture(
    `if(m.method==='ui.wait')send({jsonrpc:'2.0',id:'host-1',method:'host.call',params:{contribution:'ui:panel',method:'ui.wait'}});`,
  );
  let started!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  let aborted = false;
  const service = new ExtensionCompatibilityService({
    "ui.wait": async (_context, _params, signal) => {
      started();
      return new Promise((_resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            reject(new Error("revoked"));
          },
          { once: true },
        );
      });
    },
  });
  cleanup.push(() => service.close());
  await service.start({
    runId: "run",
    principal: "alice",
    manifest,
    executable: process.execPath,
    args: [script],
    packageRoot: root,
    files: [],
    network: [],
  });
  const pending = service.call("run", "alice", "ui:panel", "ui.wait", {});
  const rejection = expect(pending).rejects.toThrow(/closed|unknown/i);
  await entered;
  await service.stop("run", "alice");
  await rejection;
  expect(aborted).toBe(true);
});
it("handles malformed frames and unknown response IDs without fulfilling the wrong call", async () => {
  const { root, script } = await fixture(
    `if(m.method==='ui.view'){send({jsonrpc:'2.0',id:999,result:'wrong'});process.stdout.write('bad json\\n')}`,
  );
  const processHost = new ExtensionProcess({
    manifest,
    executable: process.execPath,
    args: [script],
    readPaths: [root],
  });
  cleanup.push(() => processHost.close());
  await processHost.start();
  await expect(processHost.call("ui.view", {})).rejects.toThrow();
  await Promise.all([processHost.close(), processHost.close()]);
  await expect(processHost.call("ui.view", {})).rejects.toThrow(/ready/i);
});
