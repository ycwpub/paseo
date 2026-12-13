import { expect, it } from "vitest";
import { z } from "zod";
import {
  PersonaManifestSchema,
  PersonaViewSchema,
  ExtensionViewSchema,
} from "../../../../protocol/src/extension-compatibility.js";
import { importPersonaManifest, validatePersonaView, satisfiesPersonaVersion } from "./persona.js";
import { build } from "esbuild";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { ExtensionProcess } from "./process.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { renderPersonaView, type PersonaComponentHosts } from "./view-renderer.js";
import { validatePersonaShortcut, personaWidget, callPersonaCapability } from "./capabilities.js";

const original = {
  manifest_version: 1,
  id: "example",
  name: "Example",
  version: "1.0.0",
  engines: { extension_protocol: 1 },
  runtime: { command: { "darwin-arm64": "bin/example" } },
  contributes: {
    ui: [
      { id: "home", title: "Example", placement: "nav_page" },
      { id: "small", title: "Today", placement: "widget", families: ["small"] },
    ],
    shortcuts: [
      { id: "run", title: "Run", params: [{ name: "name", title: "Name", kind: "text" }] },
    ],
  },
};
it("imports original Persona manifests without guessing binaries or granting permissions", () => {
  expect(PersonaManifestSchema.parse(original)).toEqual(original);
  const imported = importPersonaManifest(original, "darwin-arm64", {});
  expect(imported.manifest.command).toEqual(["bin/example"]);
  expect(imported.manifest.contributes.find((c) => c.id === "small")).toMatchObject({
    point: "ui",
    version: 15,
  });
  expect(imported.original.contributes?.shortcuts?.[0]?.params?.[0]?.kind).toBe("text");
  expect(() => importPersonaManifest(original, "linux-amd64", {})).toThrow(/platform/);
  expect(() =>
    importPersonaManifest(
      { ...original, engines: { extension_protocol: 1, plugin_protocol: 2 } },
      "darwin-arm64",
      {},
    ),
  ).toThrow();
  expect(() =>
    importPersonaManifest(
      { ...original, depends: [{ id: "other", version: ">=1.0.0" }] },
      "darwin-arm64",
      {},
    ),
  ).toThrow(/Dependency/);
});
it("runs both adapted program templates as real restricted child processes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "persona-templates-"));
  try {
    const binary = path.join(root, "example");
    await promisify(execFile)("go", ["build", "-o", binary, "./cmd/example"], {
      cwd: path.resolve("src/server/extension-compatibility/sdk/go"),
      env: { ...process.env, GOTOOLCHAIN: "local", GOPROXY: "off", GOSUMDB: "off" },
      timeout: 30000,
    });
    const ts = path.join(root, "example.cjs");
    await build({
      entryPoints: [path.resolve("src/server/extension-compatibility/sdk/templates/example.ts")],
      outfile: ts,
      bundle: true,
      platform: "node",
      format: "cjs",
      logLevel: "silent",
    });
    for (const [executable, args] of [
      [binary, []],
      [process.execPath, [ts]],
    ] as const) {
      const host = new ExtensionProcess({
        manifest: importPersonaManifest(original, "darwin-arm64", {}).manifest,
        executable,
        args: [...args],
        readPaths: [root],
        dialect: "persona",
      });
      try {
        await host.start();
        expect(
          await host.call("ui.render", {
            contribution: "home",
            state: "",
            placement: "nav_page",
            size: "full",
            ui_version: 15,
          }),
        ).toHaveProperty("sections");
      } finally {
        await host.close();
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 40000);
it("binds widgets and shortcut kinds and serializes UI15 local model actions without remote effects", async () => {
  const manifest = PersonaManifestSchema.parse(original);
  expect(personaWidget(manifest, "small", "small")).toMatchObject({
    placement: "widget",
    size: "small",
  });
  expect(() => personaWidget(manifest, "small", "large")).toThrow();
  expect(() => validatePersonaShortcut(manifest, "run", { other: "bad" })).toThrow();
  let sends = 0;
  const renderer = renderPersonaView(
    {
      model: { shown: true },
      sections: [
        {
          visible: { $expr: ["get", "shown"] },
          items: [{ type: "text", text: { $expr: ["concat", "Value ", "ok"] } }],
        },
      ],
    },
    { text: (item: { text: unknown }) => item.text } as unknown as PersonaComponentHosts<unknown>,
    (_section, children) => children,
    async () => {
      sends++;
    },
  );
  expect(renderer.snapshot()).toEqual([["Value ok"]]);
  await renderer.action({ id: "hide", set: { shown: { $expr: ["eq", 1, 2] } } });
  expect(renderer.snapshot()).toEqual([]);
  expect(sends).toBe(0);
  await expect(
    renderer.action({ id: "bad", set: { shown: true }, open: "https://example.com" }),
  ).rejects.toThrow();
  await expect(
    callPersonaCapability(
      "secrets.resolve",
      { contribution: "secret", reference: "ref", purpose: { kind: "extension", id: "example" } },
      async () => ({ value: 5 }),
    ),
  ).rejects.toThrow();
});
it("exchanges original Persona string-ID frames with the actual bundled TS SDK process", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "persona-sdk-"));
  const file = path.join(root, "main.cjs");
  const source = `import {connect} from '/Users/bytedance/paseo/persona/sdk/ts/src/index.ts';
    import {createInterface} from 'node:readline';
    const connection=connect({id:'example',version:'1.0.0',ui:{home:{render:()=>({sections:[{items:[{type:'text',text:'Original SDK'}]}]})}}},frame=>process.stdout.write(frame+'\\n'));
    createInterface({input:process.stdin}).on('line',line=>connection.line(line));`;
  const output = await build({
    stdin: { contents: source, resolveDir: root, sourcefile: "main.ts" },
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
    logLevel: "silent",
  });
  await writeFile(file, output.outputFiles[0]!.text);
  let disposals = 0;
  const host = new ExtensionProcess({
    manifest: importPersonaManifest(original, "darwin-arm64", {}).manifest,
    executable: process.execPath,
    args: [file],
    readPaths: [root],
    dialect: "persona",
    prepare: async () => ({
      dispose: async () => {
        disposals++;
      },
    }),
  });
  try {
    await host.start();
    const reply = await host.call("ui.render", {
      contribution: "home",
      state: "",
      placement: "nav_page",
      size: "full",
      ui_version: 15,
    });
    expect(reply).toMatchObject({ sections: [{ items: [{ text: "Original SDK" }] }] });
  } finally {
    await host.close();
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
  expect(disposals).toBe(1);
});
it("keeps UI15 and legacy view schemas pure Zod, including visibility, steps and table styles", () => {
  const view = {
    sections: [{ visible: false, items: [{ type: "text", text: "<script>literal</script>" }] }],
  };
  expect(PersonaViewSchema.parse(view)).toEqual(view);
  expect(
    PersonaViewSchema.safeParse({ sections: [{ items: [{ type: "unknown" }] }] }).success,
  ).toBe(false);
  expect(() => z.toJSONSchema(ExtensionViewSchema)).not.toThrow();
  expect(() => z.toJSONSchema(PersonaViewSchema)).not.toThrow();
});
it("checks source UI15 directed graph steps and table cell styles before native rendering", () => {
  const graph = {
    type: "graph",
    nodes: [
      { id: "a", title: "A" },
      { id: "b", title: "B" },
    ],
    edges: [{ from: "a", to: "b" }],
    steps: [{ title: "Step", nodes: ["a"], edges: [{ from: "a", to: "b" }] }],
  };
  const table = {
    type: "table",
    columns: [{ title: "State" }],
    rows: [["Done"]],
    cell_styles: [{ row: 0, col: 0, tone: "positive" }],
  };
  expect(validatePersonaView({ sections: [{ items: [graph, table] }] })).toHaveProperty("sections");
  for (const item of [
    { ...graph, steps: [{ title: "Step", edges: [{ from: "b", to: "a" }] }] },
    { ...table, cell_styles: [{ row: 1, col: 0, tone: "positive" }] },
    { ...table, cell_styles: [{ row: 0, col: 0 }] },
  ])
    expect(() => validatePersonaView({ sections: [{ items: [item] }] })).toThrow();
  expect(satisfiesPersonaVersion("1.0.0-rc.2", ">=1.0.0-rc.1 <1.0.0")).toBe(true);
  expect(
    importPersonaManifest(
      { ...original, id: "1example", version: "1.0.0-rc.2" },
      "darwin-arm64",
      {},
    ).manifest.id,
  ).toBe("1example");
});
