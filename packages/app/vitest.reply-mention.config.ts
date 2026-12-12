import base from "./vitest.config";
import { mergeConfig } from "vitest/config";

const config = mergeConfig(base, {
  optimizeDeps: {
    entries: ["src/screens/settings/channels/lark-reply-mention-field.browser.test.tsx"],
  },
});
for (const project of config.test!.projects! as { test?: { include?: string[] } }[]) {
  if (project.test?.include?.some((pattern) => pattern.includes("browser")))
    project.test.include = [
      "src/screens/settings/channels/lark-reply-mention-field.browser.test.tsx",
    ];
}
export default config;
