import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveUserHome } from "./config.js";
import { migrateModelGatewayHome } from "./model-gateway-home.js";
import {
  aggregatorDirectory,
  aggregatorLabel,
  aggregatorServiceUnitFile,
} from "./model-aggregator/paths.js";
import {
  coordinationDirectory,
  coordinationLabel,
  coordinationServiceUnitFile,
} from "./model-coordination/paths.js";

const roots: string[] = [];

async function makeTempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "paseo-model-gateway-home-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("resolveUserHome", () => {
  it("uses the OS user home for the default Paseo home and isolates custom homes", () => {
    expect(resolveUserHome(path.join(os.homedir(), ".paseo"), {})).toBe(os.homedir());
    expect(resolveUserHome("/tmp/custom-paseo-home", {})).toBe("/tmp/custom-paseo-home");
    expect(
      resolveUserHome(path.join(os.homedir(), ".paseo"), { PASEO_USER_HOME: "/tmp/explicit-user" }),
    ).toBe("/tmp/explicit-user");
  });

  it("honors an explicit userHome override", () => {
    expect(resolveUserHome(path.join(os.homedir(), ".paseo"), {}, "/tmp/override-user")).toBe(
      "/tmp/override-user",
    );
  });
});

describe("migrateModelGatewayHome", () => {
  it("copies legacy Paseo-home data and rewrites service units into the user home", async () => {
    const root = await makeTempRoot();
    const paseoHome = path.join(root, ".paseo");
    const userHome = path.join(root, "user-home");

    const legacyAggregator = aggregatorDirectory(paseoHome);
    await mkdir(legacyAggregator, { recursive: true });
    await writeFile(path.join(legacyAggregator, "aggregator.json"), '{"name":"legacy"}\n');
    await writeFile(path.join(legacyAggregator, "secrets.json"), '{"t1":"secret"}\n');
    const legacyCoordination = coordinationDirectory(paseoHome);
    await mkdir(legacyCoordination, { recursive: true });
    await writeFile(path.join(legacyCoordination, "coordination.json"), '{"enabled":true}\n');
    const legacyUnit = aggregatorServiceUnitFile(paseoHome, aggregatorLabel());
    await mkdir(path.dirname(legacyUnit), { recursive: true });
    await writeFile(
      legacyUnit,
      `<plist><string>${legacyAggregator}/aggregator-runner.mjs</string></plist>`,
    );
    const legacyCoordinationUnit = coordinationServiceUnitFile(paseoHome, coordinationLabel());
    await mkdir(path.dirname(legacyCoordinationUnit), { recursive: true });
    await writeFile(
      legacyCoordinationUnit,
      `<plist><string>${legacyCoordination}/model-coordinator.mjs</string></plist>`,
    );

    const result = await migrateModelGatewayHome(paseoHome, userHome);

    expect(result.directories).toEqual(
      expect.arrayContaining([
        path.resolve(aggregatorDirectory(userHome)),
        path.resolve(coordinationDirectory(userHome)),
      ]),
    );
    expect(
      await readFile(path.join(aggregatorDirectory(userHome), "aggregator.json"), "utf8"),
    ).toBe('{"name":"legacy"}\n');
    expect(await readFile(path.join(aggregatorDirectory(userHome), "secrets.json"), "utf8")).toBe(
      '{"t1":"secret"}\n',
    );
    expect(
      await readFile(path.join(coordinationDirectory(userHome), "coordination.json"), "utf8"),
    ).toBe('{"enabled":true}\n');

    const userUnit = aggregatorServiceUnitFile(userHome, aggregatorLabel());
    expect(result.unitFiles).toContain(userUnit);
    const userUnitContent = await readFile(userUnit, "utf8");
    expect(userUnitContent).toContain(aggregatorDirectory(userHome));
    expect(userUnitContent).not.toContain(legacyAggregator);
    const userCoordinationUnit = coordinationServiceUnitFile(userHome, coordinationLabel());
    expect(await readFile(userCoordinationUnit, "utf8")).toContain(coordinationDirectory(userHome));

    // The legacy copy stays available as a backup.
    expect(await readFile(path.join(legacyAggregator, "aggregator.json"), "utf8")).toBe(
      '{"name":"legacy"}\n',
    );
  });

  it("keeps existing user-home data and units", async () => {
    const root = await makeTempRoot();
    const paseoHome = path.join(root, ".paseo");
    const userHome = path.join(root, "user-home");
    const legacyAggregator = aggregatorDirectory(paseoHome);
    const userAggregator = aggregatorDirectory(userHome);
    await mkdir(legacyAggregator, { recursive: true });
    await mkdir(userAggregator, { recursive: true });
    await writeFile(path.join(legacyAggregator, "aggregator.json"), '{"name":"legacy"}\n');
    await writeFile(path.join(userAggregator, "aggregator.json"), '{"name":"current"}\n');
    const legacyUnit = aggregatorServiceUnitFile(paseoHome, aggregatorLabel());
    const userUnit = aggregatorServiceUnitFile(userHome, aggregatorLabel());
    await mkdir(path.dirname(legacyUnit), { recursive: true });
    await mkdir(path.dirname(userUnit), { recursive: true });
    await writeFile(legacyUnit, "legacy unit");
    await writeFile(userUnit, "current unit");

    const result = await migrateModelGatewayHome(paseoHome, userHome);

    expect(result.directories).not.toContain(path.resolve(userAggregator));
    expect(result.unitFiles).not.toContain(userUnit);
    expect(await readFile(path.join(userAggregator, "aggregator.json"), "utf8")).toBe(
      '{"name":"current"}\n',
    );
    expect(await readFile(userUnit, "utf8")).toBe("current unit");
  });

  it("is a no-op when Paseo home and user home are the same", async () => {
    const root = await makeTempRoot();
    expect(await migrateModelGatewayHome(root, root)).toEqual({
      directories: [],
      unitFiles: [],
    });
  });
});
