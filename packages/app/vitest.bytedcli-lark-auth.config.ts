import path from "node:path";
import config from "./vitest.model-gateway.config";

config.resolve!.alias = [
  {
    find: /^@getpaseo\/protocol\/(.*)$/,
    replacement: path.resolve(__dirname, "../protocol/src/$1"),
  },
  ...(config.resolve!.alias as []),
];
const browserTests = [
  "src/components/bytedcli-lark-auth-monitor.browser.test.tsx",
  "src/components/authorization-notice-dialog.browser.test.tsx",
];
config.optimizeDeps!.entries = browserTests;
for (const project of config.test!.projects! as {
  test?: { name?: string; include?: string[] };
}[]) {
  if (project.test?.name === "browser") {
    project.test.include = browserTests;
  }
}
export default config;
