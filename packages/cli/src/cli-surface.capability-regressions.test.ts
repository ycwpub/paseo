import { describe, expect, it } from "vitest";
import { createCli } from "./cli.js";
describe("canonical CLI surface", () => {
  it("exposes workflow cancellation as an operational control", async () => {
    const workflow = (await createCli()).commands.find((command) => command.name() === "workflow");
    expect(workflow?.commands.map((command) => command.name())).toContain("cancel");
  }, 30_000);
});
