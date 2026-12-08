import { describe, expect, it } from "vitest";
import { CustomCliToolsConfigSchema, buildCliToolCatalog } from "./cli-tool-catalog.js";

const tool = {
  id: "order_query",
  description: "查询订单",
  type: "python",
  code: "import json,sys; print(json.dumps(json.load(sys.stdin)))",
  inputSchema: { type: "object", properties: { orderId: { type: "string" } } },
  outputSchema: { type: "object" },
};

describe("custom script tool registrations", () => {
  it("preserves code whitespace and rejects whitespace-only code", () => {
    const code = "\nprint('x')\n";
    expect(CustomCliToolsConfigSchema.parse({ tools: [{ ...tool, code }] }).tools[0]).toMatchObject(
      { code },
    );
    expect(
      CustomCliToolsConfigSchema.safeParse({ tools: [{ ...tool, code: " \n" }] }).success,
    ).toBe(false);
  });
  it("accepts typed code and exposes invocation without publishing code", () => {
    const parsed = CustomCliToolsConfigSchema.parse({ tools: [tool] });
    expect(buildCliToolCatalog(parsed.tools)).toContainEqual({
      id: "order_query",
      name: "order_query",
      description: "查询订单",
      source: "custom",
      type: "python",
      command: "paseo tool order_query",
      usage: "paseo tool order_query --orderId <value>",
      requirements: ["Python 3"],
    });
  });

  it.each([
    { ...tool, id: "pull-master" },
    { ...tool, id: "../bad" },
    { ...tool, type: "node" },
    { ...tool, code: "" },
    { ...tool, command: ["python3"] },
    { ...tool, inputSchema: undefined },
    { ...tool, outputSchema: undefined },
    { ...tool, timeoutMs: 0 },
  ])("rejects invalid script configuration %j", (entry) => {
    expect(CustomCliToolsConfigSchema.safeParse({ tools: [entry] }).success).toBe(false);
  });
});
