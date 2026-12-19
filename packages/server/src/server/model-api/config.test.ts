import { describe, expect, it } from "vitest";

import { ModelApiConfigSchema } from "./config.js";

/** 合法 model-api 配置的最小完整对象（不含 provider）。 */
const BASE_CONFIG = {
  clientToken: "secret-token",
  grants: [{ alias: "gpt-4", model: "gpt-4-real" }],
  maxBodyBytes: 1_000_000,
  maxConcurrency: 2,
  defaultDeadlineMs: 10_000,
};

describe("ModelApiConfigSchema enabled 字段", () => {
  it("缺省 enabled 时为 true，兼容旧配置", () => {
    expect(ModelApiConfigSchema.parse(BASE_CONFIG).enabled).toBe(true);
  });

  it("支持显式关闭", () => {
    expect(ModelApiConfigSchema.parse({ ...BASE_CONFIG, enabled: false }).enabled).toBe(false);
  });

  it("grants 不能为空", () => {
    expect(() => ModelApiConfigSchema.parse({ ...BASE_CONFIG, grants: [] })).toThrow();
  });
});

describe("ModelApiConfigSchema provider 字段", () => {
  it("接受显式 provider", () => {
    const parsed = ModelApiConfigSchema.parse({ ...BASE_CONFIG, provider: "mojo" });
    expect(parsed.provider).toBe("mojo");
  });

  it("缺省 provider 时补默认 claude", () => {
    const parsed = ModelApiConfigSchema.parse(BASE_CONFIG);
    expect(parsed.provider).toBe("claude");
  });

  it("空字符串 provider 不通过校验", () => {
    expect(() => ModelApiConfigSchema.parse({ ...BASE_CONFIG, provider: "" })).toThrow();
  });
});
