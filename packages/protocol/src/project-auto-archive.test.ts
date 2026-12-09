import { describe, expect, it } from "vitest";
import { PaseoConfigRawSchema } from "./paseo-config-schema.js";

describe("Project auto archive configuration", () => {
  it("keeps older configs readable and preserves unknown keys", () => {
    expect(PaseoConfigRawSchema.parse({ project: { custom: true } })).toEqual({
      project: { custom: true },
    });
  });
  it.each([0, 1, 30])("accepts %s days including immediate archive", (days) => {
    expect(
      PaseoConfigRawSchema.parse({ project: { autoArchive: { enabled: true, days } } }).project
        ?.autoArchive,
    ).toEqual({ enabled: true, days });
  });
  it.each([-1, 1.5, "1", null, Infinity])("rejects invalid days %s", (days) => {
    expect(
      PaseoConfigRawSchema.safeParse({ project: { autoArchive: { enabled: true, days } } }).success,
    ).toBe(false);
  });
});
