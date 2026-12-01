import { describe, expect, it } from "vitest";
import { evaluateProjectCallPermission } from "@getpaseo/protocol/messages";
import { createHttpRuleFromHistory, hasEquivalentHttpRule } from "./security-request-history-model";
import {
  buildHttpRuleDraft,
  createHttpTreeRuleDraft,
  httpRuleDialogFields,
} from "./security-http-rule-dialog-model";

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
  it("preselects host/path/method scopes and allows all methods for a path", () => {
    const type = {
      kind: "http" as const,
      protocol: "http" as const,
      host: "api.example.com",
      port: 8080,
      method: "POST",
      path: "/v1",
    };
    const host = createHttpTreeRuleDraft(type, "allow", "host", "host");
    expect(httpRuleDialogFields(host).scope).toBe("host");
    const path = createHttpTreeRuleDraft(type, "deny", "path", "prefix");
    expect(path.path).toEqual({ type: "regex", value: "^/v1(?:/|$)" });
    expect(path.methods).toBeUndefined();
    expect(buildHttpRuleDraft(path, httpRuleDialogFields(path)).methods).toBeUndefined();
    const method = createHttpTreeRuleDraft(type, "allow", "method", "exact");
    expect(method.methods).toEqual(["POST"]);
    expect(method.path).toEqual({ type: "exact", value: "/v1" });
  });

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
    expect(prefix.path).toEqual({ type: "regex", value: "^/v1/" });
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

  it("matches only the path and descendants while preserving existing string prefixes", () => {
    const tree = buildHttpRuleDraft(source, {
      ...httpRuleDialogFields(source),
      scope: "prefix",
      path: "/v1",
    });
    const allows = (rule: typeof tree, path: string) =>
      evaluateProjectCallPermission(
        { enabled: true, defaultAction: "deny", httpRules: [rule] },
        { kind: "http", url: `http://api.example.com:8080${path}`, method: "GET" },
      ).allowed;
    for (const path of ["/v1", "/v1/", "/v1/orders"]) expect(allows(tree, path)).toBe(true);
    for (const path of ["/v10", "/v1-admin"]) expect(allows(tree, path)).toBe(false);
    expect(httpRuleDialogFields(tree)).toMatchObject({ scope: "prefix", path: "/v1" });
    expect(buildHttpRuleDraft(tree, httpRuleDialogFields(tree)).path).toEqual(tree.path);
    const legacy = { ...source, path: { type: "prefix" as const, value: "/v1" } };
    expect(allows(legacy, "/v10")).toBe(true);
    expect(buildHttpRuleDraft(legacy, httpRuleDialogFields(legacy)).path).toEqual(legacy.path);
  });

  it("preserves repeated slashes and escapes regex characters in tree paths", () => {
    for (const path of ["/", "/v1/", "/v1//", "/v1/a.b"]) {
      const tree = buildHttpRuleDraft(source, {
        ...httpRuleDialogFields(source),
        scope: "prefix",
        path,
      });
      expect(httpRuleDialogFields(tree).path).toBe(path);
    }
    const tree = buildHttpRuleDraft(source, {
      ...httpRuleDialogFields(source),
      scope: "prefix",
      path: "/v1//",
    });
    const regex = new RegExp(tree.path!.value);
    expect(regex.test("/v1//orders")).toBe(true);
    expect(regex.test("/v1/orders")).toBe(false);
    expect(regex.test("/v1/")).toBe(false);
    const escaped = buildHttpRuleDraft(source, {
      ...httpRuleDialogFields(source),
      scope: "prefix",
      path: "/v1/a.b",
    });
    expect(new RegExp(escaped.path!.value).test("/v1/axb")).toBe(false);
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

  it.each([
    [" API.EXAMPLE.COM. ", "api.example.com"],
    ["bücher.example", "xn--bcher-kva.example"],
    ["[2001:0db8:0:0::1]", "[2001:db8::1]"],
    ["[::ffff:8.8.8.8]", "[::ffff:808:808]"],
  ])("saves and trials the canonical exact host %s", (input, canonical) => {
    const rule = buildHttpRuleDraft(source, {
      ...httpRuleDialogFields(source),
      host: input,
      scope: "host",
    });
    expect(rule.hosts).toEqual([{ type: "exact", value: canonical }]);
    expect(
      evaluateProjectCallPermission(
        { enabled: true, defaultAction: "deny", httpRules: [rule] },
        { kind: "http", url: `http://${canonical}:8080/`, method: "GET" },
      ).allowed,
    ).toBe(true);
    expect(
      hasEquivalentHttpRule([{ ...rule, hosts: [{ type: "exact", value: input.trim() }] }], rule),
    ).toBe(true);
  });

  it("rejects URL parts and encoded hosts without folding IP families in the editor", () => {
    const fields = httpRuleDialogFields(source);
    for (const host of [
      "example.com:80",
      "a\\b",
      "%65xample.com",
      "::1",
      "[::1]:80",
      ".",
      "*.",
      "＊",
      "example.com..",
    ]) {
      expect(() => buildHttpRuleDraft(source, { ...fields, host })).toThrow("主机");
    }
    const ipv4 = buildHttpRuleDraft(source, { ...fields, host: "8.8.8.8" });
    const mapped = buildHttpRuleDraft(source, { ...fields, host: "[::ffff:8.8.8.8]" });
    expect(hasEquivalentHttpRule([ipv4], mapped)).toBe(false);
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
