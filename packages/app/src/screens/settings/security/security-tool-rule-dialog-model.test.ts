import { describe, expect, it } from "vitest";
import { buildToolCommandPresets } from "./security-tool-rule-dialog-model";

describe("security tool rule dialog model", () => {
  it("offers executable, subcommand, and full-command scopes", () => {
    expect(
      buildToolCommandPresets(
        "bytedcli --no-auto-upgrade --json api-test gen-request --psm life.settle.ledger_center --function-name MGetLedgerByLedgerId",
      ),
    ).toEqual([
      { label: "程序级", value: "bytedcli" },
      { label: "子命令级", value: "bytedcli api-test" },
      { label: "子命令级", value: "bytedcli api-test gen-request" },
      {
        label: "完整指令",
        value:
          "bytedcli --no-auto-upgrade --json api-test gen-request --psm life.settle.ledger_center --function-name MGetLedgerByLedgerId",
      },
    ]);
  });

  it("does not offer duplicate presets for an executable-only command", () => {
    expect(buildToolCommandPresets("bytedcli")).toEqual([{ label: "程序级", value: "bytedcli" }]);
  });
});
