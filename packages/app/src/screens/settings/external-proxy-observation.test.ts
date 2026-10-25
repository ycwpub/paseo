import { describe, expect, it } from "vitest";
import { resolveExternalProxyUiState } from "./external-proxy-model";

describe("external proxy recording explanation", () => {
  it("explains history recording while enforcement is off", () => {
    const state = resolveExternalProxyUiState({
      featureAdvertised: true,
      configuredEnabled: false,
    });
    expect(state.hint).toContain("记录");
    expect(state.hint).toContain("不拦截");
  });
});
