import { expect, it } from "vitest";
import { PaseoConfigRawSchema } from "./paseo-config-schema.js";
import {
  LarkGroupMessageProcessorCreateInputSchema,
  LarkSubstituteModeCreateInputSchema,
} from "./messages.js";

it("preserves deletion action and retained days when disabled", () => {
  const policy = { enabled: false, days: 7, action: "delete" };
  expect(
    PaseoConfigRawSchema.parse({ project: { autoArchive: policy } }).project?.autoArchive,
  ).toEqual(policy);
});
it("rejects an unknown retention action", () => {
  expect(
    PaseoConfigRawSchema.safeParse({
      project: { autoArchive: { enabled: true, days: 0, action: "remove-project" } },
    }).success,
  ).toBe(false);
});
it.each([LarkGroupMessageProcessorCreateInputSchema, LarkSubstituteModeCreateInputSchema])(
  "rejects simultaneous archive and deletion in channel inputs",
  (schema) => {
    const base = {
      name: "Retention",
      enabled: false,
      botId: "test",
      target: { kind: "workspace", cwd: "/tmp/test", provider: "codex", workspaceId: null },
      disclosure: { enabled: false, prompt: "" },
      autoArchiveAgent: false,
      autoDeleteAgent: true,
      autoArchiveDays: 0,
    };
    expect(schema.parse(base)).toMatchObject({ autoDeleteAgent: true });
    expect(schema.safeParse({ ...base, autoArchiveAgent: true }).success).toBe(false);
  },
);
