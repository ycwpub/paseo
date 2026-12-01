import path from "node:path";
import { defineConfig } from "@playwright/test";
import base from "../../playwright.config";

export default defineConfig({
  ...base,
  testDir: __dirname,
  testMatch: "preview-explorer.e2e.ts",
  retries: 0,
  globalSetup: path.resolve(__dirname, "../../e2e/support/global-setup.ts"),
  outputDir: "/tmp/paseo-preview-evidence-20261201/explorer",
  projects: [{ name: "browser", use: base.projects![0].use }],
});
