import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { getProviderIcon } from "./provider-icons";
import { DoubaoIcon } from "./icons/doubao-icon";
import { ClaudeIcon } from "./icons/claude-icon";

describe("public provider icon registration", () => {
  it("resolves Doubao to the exact component and forwards icon props", () => {
    const Icon = getProviderIcon("doubao");
    expect(Icon).toBe(DoubaoIcon);
    const element = createElement(Icon, { size: 23, color: "red" });
    expect(element.type).toBe(DoubaoIcon);
    expect(element.props).toEqual({ size: 23, color: "red" });
  });

  it("preserves existing aliases, catalog caching and unknown fallback", () => {
    expect(getProviderIcon("aiden-claude")).toBe(ClaudeIcon);
    expect(getProviderIcon("amp-acp")).toBe(getProviderIcon("amp-acp"));
    expect(getProviderIcon("unknown-custom")).toBe(getProviderIcon("another-unknown"));
    expect(getProviderIcon("unknown-custom")).not.toBe(DoubaoIcon);
  });
});
