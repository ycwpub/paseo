import { describe, expect, test } from "vitest";
import { configToDraft, applyDraftToConfig } from "./project-config-editor-model";
import { parseAutoArchiveDays, projectAutoArchiveToDraft } from "./project-auto-archive";

describe("Project auto archive", () => {
  test("round trips a disabled delete policy without losing days or unknown fields", () => {
    const base = {
      project: { autoArchive: { enabled: true, days: 7, action: "delete" as const, future: true } },
    };
    const draft = configToDraft(base);
    expect(draft.projectAutoArchive).toEqual({ enabled: true, days: "7", action: "delete" });
    draft.projectAutoArchive.enabled = false;
    expect(applyDraftToConfig({ draft, base }).project?.autoArchive).toEqual({
      enabled: false,
      days: 7,
      action: "delete",
      future: true,
    });
  });
  test("legacy drafts serialize archive rather than delete", () => {
    const draft = configToDraft({});
    draft.projectAutoArchive = { enabled: true, days: "0" };
    expect(applyDraftToConfig({ draft, base: {} }).project?.autoArchive).toEqual({
      enabled: true,
      days: 0,
      action: "archive",
    });
  });
  test("unsupported hosts retain raw archive config and do not add archive settings", () => {
    for (const base of [{}, { project: { autoArchive: { enabled: true, days: 7 } } }]) {
      const draft = configToDraft(base);
      draft.projectAutoArchive = { enabled: false, days: "0" };
      const next = applyDraftToConfig({ draft, base, supportsAutoArchive: false });
      expect(next.project?.autoArchive).toEqual((base as typeof next).project?.autoArchive);
    }
  });
  test("preserves unknown nested archive settings when applying a draft", () => {
    const base = { project: { autoArchive: { enabled: true, days: 7, future: { keep: true } } } };
    const draft = configToDraft(base);
    draft.projectAutoArchive = { enabled: false, days: "0" };
    expect(applyDraftToConfig({ draft, base }).project?.autoArchive).toEqual({
      enabled: false,
      days: 0,
      action: "archive",
      future: { keep: true },
    });
  });
  test("missing Project archive configuration is disabled with one day", () => {
    expect(projectAutoArchiveToDraft({})).toEqual({ enabled: false, days: "1" });
    expect(configToDraft({}).projectAutoArchive).toEqual({ enabled: false, days: "1" });
  });

  test.each([0, 1, 7])("round trips %s days without changing other Project fields", (days) => {
    const base = { project: { autoArchive: { enabled: true, days }, variables: { key: "value" } } };
    const draft = configToDraft(base);
    expect(draft.projectAutoArchive).toEqual({ enabled: true, days: String(days) });
    draft.projectAutoArchive.enabled = false;
    expect(applyDraftToConfig({ draft, base }).project).toMatchObject({
      autoArchive: { enabled: false, days },
      variables: { key: "value" },
    });
  });

  test.each(["", " ", "-1", "1.5", "Infinity", "NaN", "1e2", "0x10", "9007199254740992"])(
    "rejects invalid days %j even when disabled",
    (days) => {
      expect(() => parseAutoArchiveDays(days)).toThrow("归档 / 删除时间必须是非负整数");
      const draft = configToDraft({});
      draft.projectAutoArchive = { enabled: false, days };
      expect(() => applyDraftToConfig({ draft, base: {} })).toThrow("归档 / 删除时间");
    },
  );
});
