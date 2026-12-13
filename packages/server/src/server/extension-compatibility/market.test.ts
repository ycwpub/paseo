import { afterEach, expect, it } from "vitest";
import { mkdtemp, writeFile, readFile, symlink, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { zipSync } from "fflate";
import pino from "pino";
import { openDaemonDatabase } from "../database/index.js";
import { ExtensionMarket, ExtensionSchemaModule, digest } from "./market.js";
import {
  ExtensionManifestSchema,
  type ExtensionSource,
} from "../../../../protocol/src/extension-compatibility.js";
const cleanup: Array<() => void> = [];
afterEach(() =>
  cleanup
    .splice(0)
    .toReversed()
    .forEach((close) => close()),
);
const artifact = Buffer.from(
  JSON.stringify({
    format: 1,
    files: { "main.js": Buffer.from("original").toString("base64") },
  }),
);
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-market-test-"));
  const db = openDaemonDatabase({
    path: path.join(root, "state.sqlite"),
    modules: [ExtensionSchemaModule],
    logger: pino({ level: "silent" }),
  });
  cleanup.push(() => db.close());
  const keys = generateKeyPairSync("ed25519");
  let bytes: Buffer = artifact;
  const market = new ExtensionMarket({
    database: db,
    root: path.join(root, "packages"),
    keys: { current: keys.publicKey },
    gitRoots: [root],
    fetch: async () => bytes,
  });
  const preview = (
    id = "demo",
    version = "1.0.0",
    dependencies = {},
    source: ExtensionSource = {
      kind: "https",
      url: "https://example.com/a",
      digest: digest(artifact),
    },
  ) => {
    const manifest = ExtensionManifestSchema.parse({
      protocol: 1,
      id,
      version,
      command: ["node", "main.js"],
      contributes: [],
      dependencies,
    });
    const catalog = Buffer.from(
      JSON.stringify({ revision: version, packages: [{ manifest, source }] }),
    );
    return market.preview({
      bytes: catalog,
      signature: sign(null, catalog, keys.privateKey),
      keyId: "current",
      packageId: id,
    });
  };
  return {
    root,
    db,
    market,
    preview,
    change: (next: Buffer) => {
      bytes = next;
    },
    keys,
  };
}
it("acquires an actual pinned Git commit without running package scripts", async () => {
  const { root, market, preview } = await fixture();
  const repo = path.join(root, "git");
  await mkdir(repo);
  const git = (...args: string[]) =>
    execFileSync("/usr/bin/git", args, {
      cwd: repo,
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
    })
      .toString()
      .trim();
  git("init", "-q");
  await writeFile(path.join(repo, "bundle.json"), artifact);
  git("add", "bundle.json");
  git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "artifact");
  const commit = git("rev-parse", "HEAD");
  const p = await preview(
    "demo",
    "1.0.0",
    {},
    {
      kind: "git",
      url: repo,
      commit,
      file: "bundle.json",
      digest: digest(artifact),
    },
  );
  const installed = await market.commit(p.id);
  expect(await readFile(path.join(installed.path, "main.js"), "utf8")).toBe("original");
  await expect(
    preview(
      "demo",
      "2.0.0",
      {},
      {
        kind: "git",
        url: "/etc",
        commit,
        file: "passwd",
        digest: digest(artifact),
      },
    ),
  ).rejects.toThrow(/origin/i);
});
it("verifies OCI manifest and layer digests and refuses mismatched content", async () => {
  const { root, db, keys } = await fixture();
  const manifest = Buffer.from(
    JSON.stringify({
      schemaVersion: 2,
      layers: [{ digest: digest(artifact), size: artifact.length }],
    }),
  );
  let wrong = false;
  const market = new ExtensionMarket({
    database: db,
    root: path.join(root, "oci"),
    keys: { current: keys.publicKey },
    fetch: async (url) => {
      if (url.includes("/manifests/")) return manifest;
      return wrong ? Buffer.from("wrong") : artifact;
    },
  });
  const catalog = Buffer.from(
    JSON.stringify({
      revision: "oci",
      packages: [
        {
          manifest: ExtensionManifestSchema.parse({
            protocol: 1,
            id: "oci",
            version: "1.0.0",
            command: ["node"],
            contributes: [],
            dependencies: {},
          }),
          source: {
            kind: "oci",
            registry: "https://example.com",
            repository: "test/demo",
            digest: digest(manifest),
          },
        },
      ],
    }),
  );
  const input = {
    bytes: catalog,
    signature: sign(null, catalog, keys.privateKey),
    keyId: "current",
    packageId: "oci",
  };
  const p = await market.preview(input);
  await market.commit(p.id);
  wrong = true;
  await expect(market.preview(input)).rejects.toThrow(/digest/i);
});
it("rejects source changes, retired trust, dependency drift and retained executable tampering", async () => {
  const { root, market, preview, change } = await fixture();
  await market.commit((await preview("dep")).id);
  await market.commit((await preview("demo", "1.0.0", { dep: "1.0.0" })).id);
  await expect(market.commit((await preview("dep", "2.0.0")).id)).rejects.toThrow(/dependent/i);
  const p = await preview("demo", "2.0.0", { dep: "1.0.0" });
  change(Buffer.from("changed"));
  await expect(market.commit(p.id)).rejects.toThrow(/digest|changed/i);
  change(artifact);
  await market.commit(p.id);
  await writeFile(path.join(root, "packages", "demo", "versions", "1.0.0", "main.js"), "tampered");
  await expect(market.rollback("demo", "1.0.0")).rejects.toThrow(/digest/i);
  expect(market.installed("demo")?.version).toBe("2.0.0");
});
it("denies package parent symlinks and unpack traversal", async () => {
  const { root, market, preview, change } = await fixture();
  await mkdir(path.join(root, "packages"));
  await mkdir(path.join(root, "outside"));
  await symlink(path.join(root, "outside"), path.join(root, "packages", "demo"));
  await expect(market.commit((await preview()).id)).rejects.toThrow(/escape/i);
  const bad = Buffer.from(JSON.stringify({ format: 1, files: { "../escape": "YmFk" } }));
  change(bad);
  const p = await preview(
    "other",
    "1.0.0",
    {},
    { kind: "https", url: "https://example.com/b", digest: digest(bad) },
  );
  await expect(market.commit(p.id)).rejects.toThrow(/denied/i);
});
it("installs signed original zip bytes once under concurrent commits and checks retained files", async () => {
  const { market, preview, change, db } = await fixture();
  const bytes = Buffer.from(
    zipSync({
      "demo/persona-extension.json": Buffer.from(
        JSON.stringify({
          manifest_version: 1,
          id: "demo",
          name: "Demo",
          version: "1.0.0",
          engines: { extension_protocol: 1 },
          runtime: { command: "main.js" },
        }),
      ),
      "demo/main.js": Buffer.from("original"),
    }),
  );
  change(bytes);
  const p = await preview(
    "demo",
    "1.0.0",
    {},
    { kind: "https", url: "https://example.com/demo.zip", digest: digest(bytes) },
  );
  const result = await Promise.allSettled([market.commit(p.id), market.commit(p.id)]);
  expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(
    db.read((sql) =>
      sql.get<{ count: number }>("SELECT count(*) AS count FROM extension_compat_events"),
    )?.count,
  ).toBe(1);
  const installed = market.installed("demo")!;
  expect(await readFile(path.join(installed.path, "main.js"), "utf8")).toBe("original");
  await writeFile(path.join(installed.path, "main.js"), "modified");
  await expect(market.rollback("demo", "1.0.0")).rejects.toThrow(/digest/);
});
it("previews and commits a signed dependency closure atomically without partial activation", async () => {
  const { market, keys, db } = await fixture();
  const packages = [
    { id: "main", dependencies: { dep: "1.0.0" } },
    { id: "dep", dependencies: {} },
  ].map((p) => ({
    manifest: ExtensionManifestSchema.parse({
      protocol: 1,
      ...p,
      version: "1.0.0",
      command: ["node", "main.js"],
      contributes: [],
    }),
    source: { kind: "https", url: "https://example.com/a", digest: digest(artifact) },
  }));
  const bytes = Buffer.from(JSON.stringify({ revision: "plan", packages }));
  const previews = await market.previewPlan({
    bytes,
    signature: sign(null, bytes, keys.privateKey),
    keyId: "current",
    packageId: "main",
  });
  expect(previews.map((p) => p.packageId)).toEqual(["dep", "main"]);
  await expect(market.commit(previews[1]!.id)).rejects.toThrow(/Dependency/);
  const results = await Promise.allSettled([
    market.commitPlan(previews.map((p) => p.id)),
    market.commitPlan(previews.map((p) => p.id)),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(market.installed("main")?.version).toBe("1.0.0");
  expect(market.installed("dep")?.version).toBe("1.0.0");
  expect(
    db.read((sql) =>
      sql.get<{ count: number }>("SELECT count(*) AS count FROM extension_compat_active"),
    )?.count,
  ).toBe(2);
});
it.each(["source", "expiry"])(
  "leaves the entire closure inactive after %s fails during preparation",
  async (failure) => {
    const { root, db, keys } = await fixture();
    let now = 1000,
      committing = false,
      fetches = 0;
    const market = new ExtensionMarket({
      database: db,
      root: path.join(root, "closure"),
      keys: { current: keys.publicKey },
      now: () => now,
      fetch: async () => {
        if (committing && ++fetches === 2) {
          if (failure === "source") return Buffer.from("changed");
          now += 300001;
        }
        return artifact;
      },
    });
    const packages = [
      { id: "main", dependencies: { dep: "1.0.0" } },
      { id: "dep", dependencies: {} },
    ].map((p) => ({
      manifest: ExtensionManifestSchema.parse({
        protocol: 1,
        ...p,
        version: "1.0.0",
        command: ["node", "main.js"],
        contributes: [],
      }),
      source: { kind: "https", url: "https://example.com/a", digest: digest(artifact) },
    }));
    const bytes = Buffer.from(JSON.stringify({ revision: "closure", packages }));
    const previews = await market.previewPlan({
      bytes,
      signature: sign(null, bytes, keys.privateKey),
      keyId: "current",
      packageId: "main",
    });
    committing = true;
    await expect(market.commitPlan(previews.map((p) => p.id))).rejects.toThrow(/digest|expired/i);
    expect(market.installed("dep")).toBeUndefined();
    expect(market.installed("main")).toBeUndefined();
    expect(
      db.read((sql) =>
        sql.get<{ count: number }>("SELECT count(*) AS count FROM extension_compat_events"),
      )?.count,
    ).toBe(0);
    expect(
      db.read((sql) =>
        sql.get<{ count: number }>("SELECT count(*) AS count FROM extension_compat_active"),
      )?.count,
    ).toBe(0);
  },
);
