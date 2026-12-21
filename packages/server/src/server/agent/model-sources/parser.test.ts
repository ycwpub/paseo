import { describe, expect, test } from "vitest";
import { parseModelSourcePayload } from "./parser.js";

describe("model source parser", () => {
  test("parses ferry models with context, efforts, hidden and label prefix", () => {
    const models = parseModelSourcePayload(
      "ferry",
      [
        {
          name: "Sol Max",
          codex: "ferry-gpt-6-1-sol-max",
          context: 256000,
          efforts: ["low", "medium", "high", "xhigh"],
          hidden: false,
        },
        {
          name: "Retired",
          codex: "ferry-old",
          context: "128000",
          efforts: ["max"],
          hidden: true,
        },
        { name: "No codex id", claude: "claude-only" },
      ],
      { labelPrefix: "Ferry " },
    );

    expect(models).toEqual([
      {
        id: "ferry-gpt-6-1-sol-max",
        label: "Ferry Sol Max",
        contextWindowMaxTokens: 256000,
        thinkingOptions: [
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium" },
          { id: "high", label: "High" },
          { id: "xhigh", label: "Extra High", isDefault: true },
        ],
        defaultThinkingOptionId: "xhigh",
      },
      {
        id: "ferry-old",
        label: "Ferry Retired",
        contextWindowMaxTokens: 128000,
        thinkingOptions: [{ id: "max", label: "Max", isDefault: true }],
        defaultThinkingOptionId: "max",
        hidden: true,
      },
    ]);
  });

  test("does not duplicate an existing label prefix", () => {
    const models = parseModelSourcePayload("ferry", [{ name: "Ferry Sol", codex: "ferry-sol" }], {
      labelPrefix: "Ferry ",
    });
    expect(models[0]?.label).toBe("Ferry Sol");
  });

  test("parses openai data arrays", () => {
    const models = parseModelSourcePayload(
      "openai",
      { data: [{ id: "gpt-6" }, { id: "" }, { id: "gpt-7" }] },
      { labelPrefix: "Proxy " },
    );
    expect(models).toEqual([
      { id: "gpt-6", label: "Proxy gpt-6" },
      { id: "gpt-7", label: "Proxy gpt-7" },
    ]);
  });

  test("uses the upstream model name for openai entries and falls back to the id", () => {
    const models = parseModelSourcePayload("openai", {
      data: [
        { id: "ledger-ep-20261214193227-fjkqw", display_name: "DeepSeek-V4.1-Flash" },
        { id: "named-model", name: "Named Model" },
        { id: "model-with-model-name", model_name: "Model Name Fallback" },
        { id: "planned-model" },
      ],
    });
    expect(models).toEqual([
      { id: "ledger-ep-20261214193227-fjkqw", label: "DeepSeek-V4.1-Flash" },
      { id: "named-model", label: "Named Model" },
      { id: "model-with-model-name", label: "Model Name Fallback" },
      { id: "planned-model", label: "planned-model" },
    ]);
  });

  test("parses openai metadata from the aggregator model list", () => {
    const models = parseModelSourcePayload("openai", {
      data: [
        {
          id: "ledger-ep-20261214193227-fjkqw",
          display_name: "DeepSeek V4.1 Flash（团队方舟 · 聚合代理）",
          description: "团队方舟模型",
          context_window: 200000,
          supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }],
        },
      ],
    });
    expect(models).toEqual([
      {
        id: "ledger-ep-20261214193227-fjkqw",
        label: "DeepSeek V4.1 Flash（团队方舟 · 聚合代理）",
        description: "团队方舟模型",
        contextWindowMaxTokens: 200000,
        thinkingOptions: [
          { id: "low", label: "Low" },
          { id: "high", label: "High", isDefault: true },
        ],
        defaultThinkingOptionId: "high",
      },
    ]);
  });

  test("orders openai models by ascending priority and preserves ties", () => {
    const models = parseModelSourcePayload("openai", {
      data: [
        { id: "ferry-a", display_name: "Ferry A", priority: 100 },
        { id: "legacy", display_name: "Legacy" },
        { id: "ledger", display_name: "Ledger", priority: 200 },
        { id: "ferry-b", display_name: "Ferry B", priority: "100" },
      ],
    });
    expect(models.map((model) => model.id)).toEqual(["ferry-a", "ferry-b", "ledger", "legacy"]);
    expect(models[0]).toEqual({ id: "ferry-a", label: "Ferry A", priority: 100 });
  });

  test("parses custom mappings with nested items and optional fields", () => {
    const models = parseModelSourcePayload(
      "custom",
      {
        data: {
          models: [
            {
              code: "m-1",
              title: "Model One",
              ctx: 64000,
              efforts: ["low", "high"],
              retired: true,
            },
          ],
        },
      },
      {
        mapping: {
          items: "data.models",
          id: "code",
          label: "title",
          contextWindow: "ctx",
          efforts: "efforts",
          hidden: "retired",
        },
      },
    );
    expect(models).toEqual([
      {
        id: "m-1",
        label: "Model One",
        contextWindowMaxTokens: 64000,
        thinkingOptions: [
          { id: "low", label: "Low" },
          { id: "high", label: "High", isDefault: true },
        ],
        defaultThinkingOptionId: "high",
        hidden: true,
      },
    ]);
  });

  test("rejects malformed payloads", () => {
    expect(() => parseModelSourcePayload("ferry", {})).toThrow(/array/);
    expect(() => parseModelSourcePayload("openai", [])).toThrow(/data array/);
    expect(() => parseModelSourcePayload("custom", { items: [] })).toThrow(/items path/);
  });
});
