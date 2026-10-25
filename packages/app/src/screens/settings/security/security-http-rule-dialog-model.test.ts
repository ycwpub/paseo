import { describe, expect, it } from "vitest";
import { createHttpRuleFromHistory, hasEquivalentHttpRule } from "./security-request-history-model";
import { buildHttpRuleDraft, httpRuleDialogFields } from "./security-http-rule-dialog-model";

const source = createHttpRuleFromHistory(
  {
    kind: "http",
    protocol: "http",
    host: "api.example.com",
    port: 8080,
    method: "GET",
    path: "/v1/orders",
  },
  "allow",
  "source",
);

describe("HTTP rules from request types", () => {
  it("supports edited exact requests, path prefixes and whole hosts", () => {
    const fields = httpRuleDialogFields(source);
    const exact = buildHttpRuleDraft(source, {
      ...fields,
      id: " edited ",
      method: "post",
      path: "/v2/orders",
    });
    expect(exact).toMatchObject({
      id: "edited",
      methods: ["POST"],
      path: { type: "exact", value: "/v2/orders" },
    });
    const prefix = buildHttpRuleDraft(source, { ...fields, scope: "prefix", path: "/v1/" });
    expect(prefix.path).toEqual({ type: "prefix", value: "/v1/" });
    const host = buildHttpRuleDraft(source, { ...fields, scope: "host" });
    expect(host.methods).toBeUndefined();
    expect(host.path).toBeUndefined();
    expect(host).toMatchObject({
      protocols: ["http"],
      ports: [8080],
      hosts: [{ type: "exact", value: "api.example.com" }],
    });
  });

  it("treats HTTPS CONNECT as host scope without inventing encrypted paths", () => {
    const tunnel = { ...source, protocols: ["https" as const], methods: ["CONNECT"] };
    const fields = httpRuleDialogFields(tunnel);
    expect(fields.scope).toBe("host");
    expect(buildHttpRuleDraft(tunnel, fields).path).toBeUndefined();
    expect(() => buildHttpRuleDraft(tunnel, { ...fields, scope: "prefix" })).toThrow("CONNECT");
    expect(() =>
      buildHttpRuleDraft(source, {
        ...httpRuleDialogFields(source),
        protocol: "https",
        method: "connect",
        port: "443",
        path: "/",
      }),
    ).toThrow("CONNECT");
  });

  it("rejects malformed drafts before adding them to a policy", () => {
    const fields = httpRuleDialogFields(source);
    for (const port of ["", "0", "65536", "443.5", "abc"]) {
      expect(() => buildHttpRuleDraft(source, { ...fields, port })).toThrow("端口");
    }
    expect(() => buildHttpRuleDraft(source, { ...fields, path: "v1" })).toThrow("路径");
    expect(() => buildHttpRuleDraft(source, { ...fields, host: "https://example.com" })).toThrow(
      "主机",
    );
    expect(() => buildHttpRuleDraft(source, { ...fields, method: "GET POST" })).toThrow("方法");
    expect(() => buildHttpRuleDraft(source, { ...fields, id: " " })).toThrow("ID");
  });

  it("detects duplicate edited rules independently of IDs and case", () => {
    const fields = httpRuleDialogFields(source);
    const candidate = buildHttpRuleDraft(source, {
      ...fields,
      id: "other",
      host: "API.EXAMPLE.COM",
    });
    expect(hasEquivalentHttpRule([source], candidate)).toBe(true);
    expect(hasEquivalentHttpRule([{ ...source, enabled: false }], candidate)).toBe(false);
    expect(hasEquivalentHttpRule([source], { ...candidate, action: "deny" })).toBe(false);
    const host = buildHttpRuleDraft(source, { ...fields, scope: "host" });
    expect(hasEquivalentHttpRule([source], host)).toBe(false);
    expect(hasEquivalentHttpRule([host], { ...host, id: "another", methods: [] })).toBe(true);
  });
});
