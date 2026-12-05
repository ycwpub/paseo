import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const scan = readFileSync(new URL("./scan.tsx", import.meta.url), "utf8");
const flow = readFileSync(new URL("../index.tsx", import.meta.url), "utf8");

describe("scan add-host session integration", () => {
  it("exports callback-driven content for the add-host modal", () => {
    expect(scan).toContain("export function PairScanContent(");
    expect(flow).toContain('import { PairScanContent } from "./internal/scan"');
    expect(scan).not.toContain("router.replace");
  });

  it("uses the shared scan model and closes it when the session unmounts", () => {
    expect(scan).toContain("openPairScan({");
    expect(scan).toContain("getHostRuntimeStore().importConnectionLink");
    expect(scan).toContain("useEffect(() => () => scan.close(), [scan])");
  });

  it("keeps password and structured host-refusal handling", () => {
    expect(scan).toContain("<PairLinkModal");
    expect(scan).toContain('scanState.status === "passwordRequired"');
    expect(scan).toContain("<HostRefusalBody");
  });
});
