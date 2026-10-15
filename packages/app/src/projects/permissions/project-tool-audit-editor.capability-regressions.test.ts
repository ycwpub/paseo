import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("Project tool audit settings wiring", () => {
  it("keeps the tool audit editor reachable from Project call permissions", () => {
    const source = readFileSync(
      new URL("./project-call-permissions-editor.tsx", import.meta.url),
      "utf8",
    );

    expect(source).toContain(
      'import { ProjectToolAuditEditor } from "./project-tool-audit-editor"',
    );
    expect(source).toContain("<ProjectToolAuditEditor");
    expect(source).toContain("value={value.toolAudit}");
  });
});
