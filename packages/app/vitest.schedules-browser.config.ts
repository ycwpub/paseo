import { defineConfig } from "vitest/config";
import base from "./vitest.ark-browser.config";

export default defineConfig({
  ...base,
  optimizeDeps: {
    ...base.optimizeDeps,
    include: [...(base.optimizeDeps?.include ?? []), "react", "react-dom", "react-dom/client"],
  },
  test: {
    ...base.test,
    name: "schedules-browser",
    include: ["src/components/schedules/schedule-notification-fields.browser.test.tsx"],
  },
});
