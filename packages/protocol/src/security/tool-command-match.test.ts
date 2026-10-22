import { describe, expect, it } from "vitest";
import { extractToolCommandHierarchy } from "./tool-command-match";

describe("tool command hierarchy", () => {
  it("ignores leading global flags and builds progressive subcommand levels", () => {
    expect(
      extractToolCommandHierarchy(
        "bytedcli --no-auto-upgrade --json api-test gen-request --psm life.settle.ledger_center --function-name MGetLedgerByLedgerId",
      ),
    ).toEqual(["bytedcli", "bytedcli api-test", "bytedcli api-test gen-request"]);
  });

  it("keeps all positional subcommands before command options", () => {
    expect(
      extractToolCommandHierarchy(
        "bytedcli --no-auto-upgrade --json codebase search code --query 'LedgerTrigger repo:life_service/settle_ledger' --limit 30",
      ),
    ).toEqual([
      "bytedcli",
      "bytedcli codebase",
      "bytedcli codebase search",
      "bytedcli codebase search code",
    ]);
  });
});
