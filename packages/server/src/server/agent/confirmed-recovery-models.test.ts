import { describe, expect, it } from "vitest";
import { recoveryModels } from "./confirmed-recovery-models.js";
import type { AgentModelDefinition } from "./agent-sdk-types.js";

const model = (id: string): AgentModelDefinition => ({ provider: "codex", id, label: id });

describe("recovery model presentation", () => {
  it("rejects duplicate IDs even across providers and identical definitions", () => {
    expect(
      recoveryModels(
        [
          model("same"),
          model("same"),
          model("foreign"),
          { ...model("foreign"), provider: "claude" },
          model("unique"),
        ],
        "codex",
      ),
    ).toEqual([model("unique")]);
  });

  it("bounds selectable choices without normalizing provider IDs", () => {
    expect(
      recoveryModels(
        [
          model(""),
          model(" "),
          model(" padded "),
          { ...model("hidden"), isSelectable: false },
          ...Array.from({ length: 30 }, (_, index) => model(String(index))),
        ],
        "codex",
      ),
    ).toEqual(Array.from({ length: 16 }, (_, index) => model(String(index))));
  });

  it("keeps only Claude targets whose ordinary switch preserves disabled thinking", () => {
    const models: AgentModelDefinition[] = [
      { provider: "claude", id: "claude-opus-4-6[1m]", label: "Compatible" },
      { provider: "claude", id: "claude-haiku-4-5", label: "Incompatible" },
      {
        provider: "claude",
        id: "custom",
        label: "Custom",
        thinkingOptions: [{ id: "off", label: "Off" }],
      },
      { provider: "claude", id: "default", label: "Default" },
    ];
    expect(recoveryModels(models, "claude", "off")).toEqual([models[0]]);
  });

  it.each([undefined, null, "high", "ultracode"])(
    "does not infer ordinary thinking normalization from missing catalog options for %s",
    (thinkingOptionId) => {
      const models: AgentModelDefinition[] = [
        { provider: "claude", id: "claude-haiku-4-5", label: "Haiku" },
        { provider: "claude", id: "custom", label: "Custom" },
      ];
      expect(recoveryModels(models, "claude", thinkingOptionId)).toEqual(models);
      expect(recoveryModels([model("codex")], "codex", "off")).toEqual([model("codex")]);
    },
  );
});
