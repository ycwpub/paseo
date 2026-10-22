import { describe, expect, it } from "vitest";
import { ar, en, es, fr, ja, ko, ptBR, ru, zhCN } from "./resources/resolved-resources";

describe("tool catalog translations", () => {
  it("provides Chinese tools navigation and all catalog copy", () => {
    expect(zhCN.settings.hostSections.tools).toBe("工具");
    expect(zhCN.settings.host.tools.title).toBe("CLI 工具");
    expect(zhCN.settings.host.tools.sources.builtin).toBe("内置");
    expect(zhCN.settings.host.tools.sources.custom).toBe("自定义");
    expect(zhCN.settings.host.tools.unsupported).toContain("升级");
    expect(zhCN.settings.host.tools.offline).toContain("离线");
    expect(zhCN.settings.host.tools.copied).toBe("已复制");
  });

  it("merges catalog keys into every supported locale", () => {
    const expected = Object.keys(en.settings.host.tools);
    for (const resource of [ar, es, fr, ja, ko, ptBR, ru, zhCN]) {
      expect(Object.keys(resource.settings.host.tools)).toEqual(expected);
      expect(resource.settings.hostSections.tools).toBeTruthy();
      expect(resource.settings.host.tools.configPath).toContain("{{path}}");
    }
  });
});
