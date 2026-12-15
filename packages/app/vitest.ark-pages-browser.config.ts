import { defineConfig } from "vitest/config";
import base from "./vitest.ark-browser.config";

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    name: "ark-pages-browser",
    include: [
      "src/provider-settings/internal/ark-provider-page.browser.test.tsx",
      "src/provider-settings/internal/ark-connection-sheet.browser.test.tsx",
    ],
  },
});
