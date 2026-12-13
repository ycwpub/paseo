import { expect, it } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { build } from "esbuild";
import pino from "pino";
import { openDaemonDatabase } from "../database/index.js";
import { ExecutionMesh, ExecutionMeshSchemaModule } from "./service.js";

it("serializes real competing processes against the shared SQLite capacity", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-mesh-competition-"));
  const dbPath = path.join(root, "state.sqlite");
  const database = openDaemonDatabase({
    path: dbPath,
    modules: [ExecutionMeshSchemaModule],
    logger: pino({ level: "silent" }),
  });
  try {
    const mesh = new ExecutionMesh({ database, now: () => 1000 });
    mesh.registerNode({
      id: "node",
      principal: "alice",
      pin: `sha256:${"a".repeat(64)}`,
      pool: "pool",
      platform: "darwin",
      arch: "arm64",
      capacity: 1,
      quota: 10,
      version: "1",
      capabilities: [],
      heartbeatAt: 1000,
      revoked: false,
    });
    const moduleDir = path.resolve("src/server/execution-mesh");
    const dbDir = path.resolve("src/server/database");
    const built = await build({
      stdin: {
        contents: `import {ExecutionMesh,ExecutionMeshSchemaModule} from ${JSON.stringify(
          path.join(moduleDir, "service.ts"),
        )}; import {openDaemonDatabase} from ${JSON.stringify(
          path.join(dbDir, "index.ts"),
        )}; import pino from 'pino'; const database=openDaemonDatabase({path:process.argv[2],modules:[ExecutionMeshSchemaModule],logger:pino({level:'silent'})}); const mesh=new ExecutionMesh({database,now:()=>1000}); process.stdout.write('READY\\n'); process.stdin.once('data',()=>{try{const lease=mesh.reserve({taskId:process.argv[3],principal:'alice',pool:'pool',capabilities:[],cost:1,ttlMs:1000});process.stdout.write(JSON.stringify({ok:true,fence:lease.fence})+'\\n')}catch{process.stdout.write(JSON.stringify({ok:false})+'\\n')}finally{database.close()}});`,
        resolveDir: path.resolve("."),
      },
      bundle: true,
      platform: "node",
      format: "cjs",
      write: false,
      logLevel: "silent",
    });
    const script = path.join(root, "competitor.cjs");
    await writeFile(script, built.outputFiles[0]!.contents);
    const children = ["one", "two"].map((task) =>
      spawn(process.execPath, [script, dbPath, task], {
        stdio: ["pipe", "pipe", "pipe"],
      }),
    );
    try {
      const outputs = await Promise.all(
        children.map(
          (child) =>
            new Promise<string>((resolve) => {
              let output = "";
              child.stdout.on("data", (chunk) => {
                output += chunk;
                if (output.includes("READY\n")) resolve(output);
              });
            }),
        ),
      );
      expect(outputs.every((v) => v.includes("READY"))).toBe(true);
      const results = children.map(
        (child) =>
          new Promise<{ ok: boolean }>((resolve, reject) => {
            let output = "";
            let diagnostic = "";
            const timer = setTimeout(() => reject(new Error("Competition deadline")), 10000);
            child.stdout.on("data", (chunk) => {
              output += chunk;
            });
            child.stderr.on("data", (chunk) => {
              diagnostic += chunk;
            });
            child.on("error", reject);
            child.on("exit", (code) => {
              clearTimeout(timer);
              if (code !== 0) reject(new Error(diagnostic));
              else {
                try {
                  resolve(JSON.parse(output.trim()));
                } catch (error) {
                  reject(error);
                }
              }
            });
          }),
      );
      for (const child of children) child.stdin.end("GO\n");
      expect((await Promise.all(results)).filter((r) => r.ok)).toHaveLength(1);
      expect(
        database.read((sql) =>
          sql.get<{ n: number }>("SELECT count(*) n FROM execution_mesh_leases WHERE active=1"),
        )?.n,
      ).toBe(1);
    } finally {
      for (const child of children) child.kill();
    }
  } finally {
    database.close();
  }
}, 20000);
