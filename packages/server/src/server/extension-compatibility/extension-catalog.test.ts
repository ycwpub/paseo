import { afterEach, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { generateKeyPairSync, sign } from "node:crypto";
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
  JSON.stringify({ format: 1, files: { "main.js": Buffer.from("original").toString("base64") } }),
);
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-catalog-test-"));
  const db = openDaemonDatabase({
    path: path.join(root, "state.sqlite"),
    modules: [ExtensionSchemaModule],
    logger: pino({ level: "silent" }),
  });
  cleanup.push(() => db.close());
  const keys = generateKeyPairSync("ed25519");
  const market = new ExtensionMarket({
    database: db,
    root: path.join(root, "packages"),
    keys: { current: keys.publicKey },
    gitRoots: [root],
    fetch: async () => artifact,
  });
  const source: ExtensionSource = {
    kind: "https",
    url: "https://example.com/a",
    digest: digest(artifact),
  };
  const catalogFor = (id: string, version: string) => {
    const manifest = ExtensionManifestSchema.parse({
      protocol: 1,
      id,
      version,
      command: ["node", "main.js"],
      contributes: [],
      dependencies: {},
    });
    return Buffer.from(JSON.stringify({ revision: version, packages: [{ manifest, source }] }));
  };
  const preview = (id: string, version: string, signature?: Buffer) =>
    market.preview({
      bytes: catalogFor(id, version),
      signature: signature ?? sign(null, catalogFor(id, version), keys.privateKey),
      keyId: "current",
      packageId: id,
    });
  return { root, db, market, preview };
}

it("enumerates installed packages and retained versions after two commits", async () => {
  const { market, preview } = await fixture();
  const first = await preview("demo", "1.0.0");
  await market.commit(first.id);
  const second = await preview("demo", "2.0.0");
  await market.commit(second.id);
  expect(market.listInstalled().map((i) => i.id)).toEqual(["demo"]);
  expect(market.installed("demo")?.version).toBe("2.0.0");
  expect(market.retainedVersions("demo").map((v) => v.version)).toEqual(["1.0.0", "2.0.0"]);
  const catalog = market.listCatalog();
  expect(catalog.installed).toHaveLength(1);
  expect(catalog.retained["demo"]).toHaveLength(2);
});

it("rejects an invalid catalog signature before any acquisition", async () => {
  const { market, preview } = await fixture();
  await expect(preview("demo", "1.0.0", Buffer.alloc(64))).rejects.toThrow(/signature denied/i);
  expect(market.listInstalled()).toEqual([]);
});
