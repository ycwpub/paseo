import { describe, expect, it } from "vitest";
import { buildCliToolCatalog, CustomCliToolsConfigSchema } from "./cli-tool-catalog.js";

describe("CLI tool catalog", () => {
  it("includes builtins and derives custom invocation from the ID", () => {
    const config = CustomCliToolsConfigSchema.parse({
      tools: [{ id: "hello", command: ["node", "hello.js"] }],
    });
    expect(buildCliToolCatalog(config.tools)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "pull-master", source: "builtin" }),
        expect.objectContaining({
          id: "hello",
          name: "hello",
          source: "custom",
          command: "paseo tool hello",
        }),
      ]),
    );
  });

  it.each([
    { tools: [{ id: "ls", command: ["node"] }] },
    { tools: [{ id: "list", command: ["node"] }] },
    { tools: [{ id: "help", command: ["node"] }] },
    { tools: [{ id: "pull-master", command: ["node"] }] },
    { tools: [{ id: "Bad_ID", command: ["node"] }] },
    { tools: [{ id: "hello", command: [] }] },
    { tools: [{ id: "hello", command: [" "] }] },
    { tools: [{ id: "hello", command: ["node", "\u0000"] }] },
    { tools: [{ id: "hello", command: ["node"], typo: true }] },
    {
      tools: [
        { id: "hello", command: ["node"] },
        { id: "hello", command: ["node"] },
      ],
    },
    { tools: [], typo: true },
  ])("rejects ambiguous or invalid registrations: %j", (config) => {
    expect(CustomCliToolsConfigSchema.safeParse(config).success).toBe(false);
  });
});
