import { describe, expect, it } from "vitest";
import {
  OPTIONAL_INJECTIONS,
  resolveExecutionProfile,
  type ExecutionProfileInput,
} from "./execution-profile.js";

const baseInput = (overrides: Partial<ExecutionProfileInput> = {}): ExecutionProfileInput => ({
  config: { zeroInjection: false },
  mandatoryStandards: [],
  mandatoryZeroInjectionConflict: false,
  globalResidual: false,
  ...overrides,
});

describe("execution profile resolver", () => {
  it("preserves the existing default mode and skips nothing", () => {
    const resolved = resolveExecutionProfile(baseInput());
    expect(resolved.zeroInjection).toBe(false);
    expect(resolved.reject).toBeNull();
    for (const key of OPTIONAL_INJECTIONS) {
      expect(resolved.skip[key]).toBe(false);
    }
  });

  it("skips all optional injections under zero-injection mode", () => {
    const resolved = resolveExecutionProfile(baseInput({ config: { zeroInjection: true } }));
    expect(resolved.reject).toBeNull();
    for (const key of OPTIONAL_INJECTIONS) {
      expect(resolved.skip[key]).toBe(true);
    }
  });

  it("always retains mandatory standards even under zero injection", () => {
    const resolved = resolveExecutionProfile(
      baseInput({ config: { zeroInjection: true }, mandatoryStandards: ["standard-a"] }),
    );
    expect(resolved.mandatoryStandards).toEqual(["standard-a"]);
    expect(resolved.reject).toBeNull();
  });

  it("rejects when a mandatory standard conflicts with zero injection", () => {
    const resolved = resolveExecutionProfile(
      baseInput({ config: { zeroInjection: true }, mandatoryZeroInjectionConflict: true }),
    );
    expect(resolved.reject).toContain("conflicts with zero injection");
  });

  it("rejects when owned global skill/plugin residual is detected", () => {
    const resolved = resolveExecutionProfile(
      baseInput({ config: { zeroInjection: true }, globalResidual: true }),
    );
    expect(resolved.reject).toContain("residual");
  });

  it("does not reject on residual or conflict in the default (non-zero) mode", () => {
    const resolved = resolveExecutionProfile(
      baseInput({ globalResidual: true, mandatoryZeroInjectionConflict: true }),
    );
    expect(resolved.reject).toBeNull();
  });
});
