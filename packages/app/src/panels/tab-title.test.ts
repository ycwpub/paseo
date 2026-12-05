import * as indexedDb from "fake-indexeddb";
import { afterEach, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";

Object.assign(globalThis, indexedDb);
const { readTabTitle } = await import("./tab-title");
afterEach(async () => {
  await i18n.changeLanguage("en");
});

it.each(["en", "zh-CN"])(
  "reads the task summary title in %s without loading panel data",
  async (language) => {
    await i18n.changeLanguage(language);
    expect(
      readTabTitle({
        serverId: "title-host",
        workspaceId: "title-workspace",
        target: { kind: "task_summary" },
      }),
    ).toBe(i18n.t("agentPanel.taskSummary.title"));
  },
);
