import { expect, it } from "vitest";
import { planPersonaInstallation } from "./installation-plan.js";
const manifest = (id: string, depends: unknown[] = []) => ({
  manifest_version: 1,
  id,
  name: id,
  version: "1.0.0",
  engines: { extension_protocol: 1 },
  runtime: { command: "bin/main" },
  depends,
});
it("resolves original dependency ranges topologically and plans integrity-pinned tools without effects", () => {
  const tools = [
    {
      name: "hello",
      version: "2.0.0",
      requires: ["node"],
      npm: {
        package: "@example/hello",
        version: "2.0.0",
        integrity: `sha512-${Buffer.alloc(64).toString("base64")}`,
      },
    },
    {
      name: "node",
      version: "1.0.0",
      archive: {
        "darwin-arm64": {
          url: "https://example.com/node.tgz",
          sha256: "a".repeat(64),
          path: "bin/node",
        },
      },
    },
  ];
  const plan = planPersonaInstallation(
    "main",
    [{ ...manifest("main", [{ id: "dep", version: ">=1.0.0 <2.0.0" }]), tools }, manifest("dep")],
    "darwin-arm64",
    {},
  );
  expect(plan.packages.map((p) => p.manifest.id)).toEqual(["dep", "main"]);
  expect(plan.packages[1]?.manifest.dependencies).toEqual({ dep: "1.0.0" });
  expect(plan.tools.map((t) => t.name)).toEqual(["node", "hello"]);
  expect(plan.tools[1]).toMatchObject({
    kind: "npm",
    url: "https://registry.npmjs.org/@example/hello/-/hello-2.0.0.tgz",
    executeScripts: false,
    installDependencies: false,
  });
  expect(plan.phases).toEqual([
    "verify",
    "unpack",
    "tools",
    "commit",
    "prepare",
    "initialize",
    "dispose",
  ]);
});
it("fails closed on version ambiguity, cycles, unpinned/npm scripts and tool path escapes", () => {
  expect(() =>
    planPersonaInstallation(
      "main",
      [
        manifest("main", [{ id: "dep" }]),
        manifest("dep"),
        { ...manifest("dep"), version: "2.0.0" },
      ],
      "darwin-arm64",
      {},
    ),
  ).toThrow(/ambiguous/);
  expect(() =>
    planPersonaInstallation(
      "main",
      [manifest("main", [{ id: "dep" }]), manifest("dep", [{ id: "main" }])],
      "darwin-arm64",
      {},
    ),
  ).toThrow(/cycle/);
  for (const tool of [
    { name: "x", version: "1", npm: { package: "x", version: "latest", integrity: "sha512-bad" } },
    {
      name: "x",
      version: "1",
      archive: {
        "darwin-arm64": { url: "https://example.com/x", sha256: "a".repeat(64), path: "../bin" },
      },
    },
    {
      name: "x",
      version: "1",
      requires: ["missing"],
      archive: { "darwin-arm64": { url: "https://example.com/x", sha256: "a".repeat(64) } },
    },
  ])
    expect(() =>
      planPersonaInstallation("main", [{ ...manifest("main"), tools: [tool] }], "darwin-arm64", {}),
    ).toThrow();
});
