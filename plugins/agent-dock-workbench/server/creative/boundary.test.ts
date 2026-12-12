import path from "node:path";
import { expect, it } from "vitest";
import { compilePlugin } from "../../../../packages/server/src/server/plugins/compiler.js";
import { evaluateBundle } from "../../../../packages/server/src/server/plugins/bundle-evaluator.js";
import { hex } from "./themes.js";

it("compiles the shared creative contracts for the native client without Node dependencies", async () => {
  const client = path.resolve("plugins/agent-dock-workbench/index.client.tsx");
  const compiled = await compilePlugin({ client });
  expect(compiled.clientBundle).toContain("creative.trace.export");
  expect(compiled.clientBundle).not.toContain("punycode");
  expect(compiled.clientBundle).not.toContain("markdown-it");
  expect(compiled.clientBundle).not.toContain("playwright");
  expect(compiled.clientBundle).not.toContain("mermaidRuntimeHtml");
  expect(compiled.clientBundle).not.toContain("shikijs");
  expect(compiled.clientBundle).not.toContain("data-qr-module");
  expect(compiled.clientBundle).not.toMatch(/(?:from|require\()["']node:/);
});

it("normalizes short RGB and RGBA colors and composites alpha", () => {
  expect(hex("#abc")).toBe("#aabbcc");
  expect(hex("#0008")).toBe("#777777");
  expect(hex("#ABC")).toBe("#aabbcc");
});
it("evaluates the full server entry without parser filesystem globals", async () => {
  const compiled = await compilePlugin({
    server: path.resolve("plugins/agent-dock-workbench/index.server.ts"),
  });
  expect(evaluateBundle(compiled.serverBundle!)).toBeTypeOf("function");
});
