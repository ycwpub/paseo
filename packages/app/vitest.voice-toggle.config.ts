import base from "./vitest.config";
import { mergeConfig } from "vitest/config";

// Bounded harness: avoid scanning unrelated browser tests with stale icon stubs.
const config = mergeConfig(base, {
  optimizeDeps: {
    entries: ["src/screens/settings/channels/lark-voice-message-field.browser.test.tsx"],
  },
});
for (const project of config.test!.projects! as { test?: { include?: string[] } }[]) {
  if (project.test?.include?.some((pattern) => pattern.includes("browser")))
    project.test.include = [
      "src/screens/settings/channels/lark-voice-message-field.browser.test.tsx",
    ];
}
export default config;
