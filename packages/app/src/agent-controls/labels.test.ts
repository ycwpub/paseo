import { afterEach, describe, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import {
  formatAgentControlDescription,
  formatAgentModeLabel,
  formatAgentOptionControl,
  formatThinkingOptionLabel,
} from "./labels";

afterEach(async () => {
  await i18n.changeLanguage("en");
});

describe("formatAgentControlDescription", () => {
  it("translates the observed provider permission descriptions and restores English", async () => {
    const description = "Edit files and run commands with Codex's default approval flow.";
    await i18n.changeLanguage("zh-CN");
    expect(formatAgentControlDescription(description)).toBe(
      "按照 Codex 默认审批流程编辑文件和运行命令。",
    );
    expect(
      formatAgentControlDescription(
        "Edit files, run commands, and access the network without additional prompts.",
      ),
    ).toBe("编辑文件、运行命令和访问网络，无需额外提示。");
    await i18n.changeLanguage("en");
    expect(formatAgentControlDescription(description)).toBe(description);
  });

  it("translates known feature descriptions without rewriting custom provider text", async () => {
    await i18n.changeLanguage("zh-CN");
    expect(
      formatAgentOptionControl({
        type: "toggle",
        key: "plan_mode",
        label: "Plan",
        description: "Switch Codex into planning-only collaboration mode",
      }).description,
    ).toBe("将 Codex 切换为仅规划的协作模式");
    expect(formatAgentControlDescription("Custom policy for Muse Code")).toBe(
      "Custom policy for Muse Code",
    );
    expect(formatAgentControlDescription(undefined)).toBeUndefined();
  });
});

describe("formatAgentModeLabel", () => {
  it("sentence-cases provider mode labels", () => {
    expect(formatAgentModeLabel({ id: "plan", label: "Plan" })).toBe("Plan");
    expect(formatAgentModeLabel({ id: "full-access", label: "Full Access" })).toBe("Full access");
    expect(formatAgentModeLabel({ id: "auto-review", label: "Auto-review" })).toBe("Auto-review");
    expect(formatAgentModeLabel({ id: "read_only", label: "read_only" })).toBe("Read only");
    expect(formatAgentModeLabel({ id: "acceptEdits", label: "acceptEdits" })).toBe("Accept edits");
  });

  it("uses the canonical mode label when no provider label is available", () => {
    expect(formatAgentModeLabel({ id: "auto-review" })).toBe("Auto-review");
  });
});

describe("formatThinkingOptionLabel", () => {
  it("formats compact thinking option labels for display", () => {
    expect(formatThinkingOptionLabel({ id: "none", label: "none" })).toBe("None");
    expect(formatThinkingOptionLabel({ id: "low", label: "low" })).toBe("Low");
    expect(formatThinkingOptionLabel({ id: "medium", label: "medium" })).toBe("Medium");
    expect(formatThinkingOptionLabel({ id: "high", label: "high" })).toBe("High");
    expect(formatThinkingOptionLabel({ id: "xhigh", label: "xhigh" })).toBe("Extra high");
  });

  it("sentence-cases split provider labels", () => {
    expect(formatThinkingOptionLabel({ id: "extra_high", label: "extra_high" })).toBe("Extra high");
    expect(formatThinkingOptionLabel({ id: "think-hard", label: "think-hard" })).toBe("Think hard");
    expect(formatThinkingOptionLabel({ id: "xhigh", label: "XHigh" })).toBe("Extra high");
  });

  it("preserves provider-supplied xhigh labels with extra detail", () => {
    expect(formatThinkingOptionLabel({ id: "xhigh", label: "XHigh (56 | 8m)" })).toBe(
      "Extra high (56 | 8m)",
    );
    expect(formatThinkingOptionLabel({ id: "xhigh", label: "XHigh (45 | 6m)" })).toBe(
      "Extra high (45 | 6m)",
    );
    expect(formatThinkingOptionLabel({ id: "xhigh" })).toBe("Extra high");
    expect(formatThinkingOptionLabel({ id: "xhigh", label: "Extra high" })).toBe("Extra high");
  });
});
