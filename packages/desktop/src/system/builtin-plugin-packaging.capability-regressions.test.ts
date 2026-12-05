import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import YAML from "yaml";
import { resolveBuiltinPluginsRoot } from "../../../server/src/server/plugins/builtin/index.js";

const desktop = fileURLToPath(new URL("../../", import.meta.url));

test.each(["electron-builder.yml", "electron-builder-test.yml"])(
  "%s supplies the built-in directory expected outside app.asar",
  async (name) => {
    const config = YAML.parse(await readFile(path.join(desktop, name), "utf8"));
    const resources = path.resolve("/test/Paseo.app/Contents/Resources");
    const moduleUrl = pathToFileURL(
      path.join(
        resources,
        "app.asar/node_modules/@getpaseo/server/dist/server/plugins/builtin/index.js",
      ),
    );
    const expectedRoot = resolveBuiltinPluginsRoot(moduleUrl);
    const copy = config.extraResources.find(
      (entry: { to: string }) => path.join(resources, entry.to) === expectedRoot,
    );
    expect(copy).toBeDefined();
    expect(path.resolve(desktop, copy.from)).toBe(
      path.resolve(desktop, "../server/dist/server/builtin-plugins"),
    );
  },
);
