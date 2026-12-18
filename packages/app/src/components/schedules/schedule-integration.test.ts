import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

describe("integrated schedule surfaces", () => {
  it("passes the schedule's host to model configuration and provider icons", () => {
    const row = source("./schedule-row.tsx");
    expect(row).toContain("useProviderIcon");
    expect(row).toContain("serverId={serverId}");
    const form = source("./schedule-form-sheet.tsx");
    expect(form).toContain("ModelConfigBox");
    expect(form).toContain("serverId={state.selectedServerId}");
  });

  it("distinguishes connecting hosts from failed schedule requests", () => {
    const screen = source("../../screens/schedules-screen.tsx");
    expect(screen).toContain("hostWarnings");
    expect(screen).toContain('reason === "connecting"');
  });

  it("uses the shared control size type without changing form density", () => {
    const form = source("./schedule-form-sheet.tsx");
    expect(form).toContain("type ControlSize");
    expect(form).not.toContain("FieldControlSize");
  });
});
