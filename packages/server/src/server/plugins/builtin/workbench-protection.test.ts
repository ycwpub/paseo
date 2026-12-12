import { expect, test } from "vitest";
import { isWorkbenchCompanionProtected } from "./workbench-protection.js";

test("only active companion metadata protects automatic retention and runtime cleanup", () => {
  expect(
    isWorkbenchCompanionProtected({
      metadata: { "agent-dock-workbench.companion": { protected: true } },
    }),
  ).toBe(true);
  for (const value of [null, false, {}, { protected: false }, { protected: "true" }])
    expect(
      isWorkbenchCompanionProtected({ metadata: { "agent-dock-workbench.companion": value } }),
    ).toBe(false);
  expect(isWorkbenchCompanionProtected()).toBe(false);
});
