import { describe, expect, it } from "vitest";
import type { CliToolDescriptor } from "@getpaseo/protocol/tools/cli-tool-catalog";
import { filterCliTools, getToolCatalogStatus, toolCatalogQueryKey } from "./tool-catalog-model";

const tools: CliToolDescriptor[] = [
  {
    id: "sync",
    name: "Update checkout",
    description: "Pull the main branch",
    source: "builtin",
    command: "paseo tool sync",
    usage: "paseo tool sync /repo",
    requirements: ["Git"],
  },
  {
    id: "summary",
    name: "Print summary",
    description: "Summarize the workspace",
    source: "custom",
    command: "paseo tool summary",
    usage: "paseo tool summary -- /repo",
    requirements: ["Python 3"],
  },
];

describe("tool catalog model", () => {
  it("searches names, descriptions, and commands case-insensitively", () => {
    expect(filterCliTools(tools, "  CHECKOUT  ", "all")).toEqual([tools[0]]);
    expect(filterCliTools(tools, "main branch", "all")).toEqual([tools[0]]);
    expect(filterCliTools(tools, "tool summary", "all")).toEqual([tools[1]]);
  });

  it("combines source and search filters without changing the catalog", () => {
    expect(filterCliTools(tools, "", "builtin")).toEqual([tools[0]]);
    expect(filterCliTools(tools, "", "custom")).toEqual([tools[1]]);
    expect(filterCliTools(tools, "checkout", "custom")).toEqual([]);
    expect(filterCliTools(tools, "unknown", "all")).toEqual([]);
    expect(filterCliTools(tools, " ", "all")).toEqual(tools);
    expect(tools).toHaveLength(2);
  });

  it("isolates cache entries by Host", () => {
    expect(toolCatalogQueryKey("host-a")).toEqual(["cli-tool-catalog", "host-a"]);
    expect(toolCatalogQueryKey("host-b")).not.toEqual(toolCatalogQueryKey("host-a"));
  });

  it("shows offline before capability or query errors", () => {
    expect(
      getToolCatalogStatus({
        connected: false,
        supported: false,
        isLoading: true,
        error: "Connection lost",
      }),
    ).toBe("offline");
  });

  it("requires an upgrade when a connected Host lacks the capability", () => {
    expect(
      getToolCatalogStatus({
        connected: true,
        supported: false,
        isLoading: false,
        error: null,
      }),
    ).toBe("unsupported");
  });

  it("distinguishes loading, request failure, and a ready catalog", () => {
    const input = { connected: true, supported: true, isLoading: true, error: null };
    expect(getToolCatalogStatus(input)).toBe("loading");
    expect(getToolCatalogStatus({ ...input, isLoading: false, error: "Failed" })).toBe("error");
    expect(getToolCatalogStatus({ ...input, isLoading: false })).toBe("ready");
  });
});
