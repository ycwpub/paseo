import { describe, expect, it } from "vitest";
import {
  evaluateHttpPermissionLayer,
  evaluateProjectCallPermission,
  type ProjectHttpPermissionRule,
} from "./project-call-permissions.js";

function decisions(rule: ProjectHttpPermissionRule, host: string, path = "/") {
  const rules: ProjectHttpPermissionRule[] =
    rule.action === "deny" ? [{ id: "fallback", action: "allow" }, rule] : [rule];
  const request = { kind: "http" as const, url: `https://${host}${path}`, method: "GET" };
  return [
    evaluateProjectCallPermission(
      { enabled: true, defaultAction: "deny", httpRules: rules },
      request,
    ),
    evaluateHttpPermissionLayer({ enabled: true, rules }, request, "global_external_proxy"),
    evaluateHttpPermissionLayer({ enabled: true, rules }, request, "project_external_proxy"),
  ];
}

function expectMatch(rule: ProjectHttpPermissionRule, host: string, path = "/") {
  for (const result of decisions(rule, host, path)) {
    expect(result.matchedRuleId).toBe(rule.id);
    expect(result.reason).toBe(rule.action === "deny" ? "matched_deny" : "matched_allow");
  }
}

describe("HTTP permission URL matching", () => {
  it.each([
    ["API.example.com", "api.example.com."],
    ["example.com.", "example.com"],
    ["bücher.example", "xn--bcher-kva.example"],
    ["[2001:0db8:0:0::1]", "[2001:db8::1]"],
  ])("uses one exact host identity for stored %s and requested %s", (stored, requested) => {
    for (const action of ["deny", "allow"] as const) {
      expectMatch({ id: action, action, hosts: [{ type: "exact", value: stored }] }, requested);
    }
  });

  it.each([
    ["8.8.8.8", "[::ffff:8.8.8.8]"],
    ["[::ffff:8.8.8.8]", "8.8.8.8"],
    ["[::ffff:0808:0808]", "8.8.8.8"],
  ])("blocks IPv4 mapped equivalents of %s without widening allow", (stored, requested) => {
    expectMatch(
      { id: "deny", action: "deny", hosts: [{ type: "exact", value: stored }] },
      requested,
    );
    for (const result of decisions(
      { id: "allow", action: "allow", hosts: [{ type: "exact", value: stored }] },
      requested,
    )) {
      expect(result.matchedRuleId).toBeNull();
    }
  });

  it("retains host pattern spelling and applies IP aliases only to denies", () => {
    for (const [type, value] of [
      ["prefix", "8.8."],
      ["glob", "8.8.*"],
      ["regex", "^8\\.8\\."],
    ] as const) {
      expectMatch({ id: type, action: "deny", hosts: [{ type, value }] }, "[::ffff:8.8.8.8]");
      for (const result of decisions(
        { id: type, action: "allow", hosts: [{ type, value }] },
        "[::ffff:8.8.8.8]",
      ))
        expect(result.matchedRuleId).toBeNull();
    }
    for (const [type, value] of [
      ["prefix", "API."],
      ["glob", "bücher.*"],
      ["regex", "^API\\."],
    ] as const) {
      for (const result of decisions(
        { id: value, action: "allow", hosts: [{ type, value }] },
        "api.example.com",
      ))
        expect(result.matchedRuleId).toBeNull();
    }
    expectMatch(
      { id: "wildcard", action: "allow", hosts: [{ type: "exact", value: "*" }] },
      "example.com",
    );
  });

  it.each([
    [{ type: "exact", value: "/admin" }, "/%61dmin"],
    [{ type: "prefix", value: "/admin" }, "/%61dmin/users"],
    [{ type: "glob", value: "/admin/*" }, "/%61dmin/users"],
    [{ type: "regex", value: "^/admin(?:/|$)" }, "/%61dmin/users"],
    [{ type: "exact", value: "/a.b/~user" }, "/a%2Eb/%7euser"],
    [{ type: "exact", value: "/%61dmin" }, "/%61dmin"],
  ] as const)("matches deny paths in raw or single unreserved views", (path, requested) => {
    expectMatch({ id: "deny", action: "deny", path }, "example.com", requested);
  });

  it("does not decode allow paths, reserved characters or repeated escapes", () => {
    for (const result of decisions(
      { id: "allow", action: "allow", path: { type: "exact", value: "/admin" } },
      "example.com",
      "/%61dmin",
    ))
      expect(result.matchedRuleId).toBeNull();
    expectMatch(
      { id: "encoded", action: "allow", path: { type: "exact", value: "/%61dmin" } },
      "example.com",
      "/%61dmin",
    );
    for (const [rulePath, requested] of [
      ["/admin", "/%2561dmin"],
      ["/admin/users", "/admin%2Fusers"],
      ["/admin;users", "/admin%3Busers"],
      ["/中", "/%E4%B8%AD"],
    ]) {
      for (const result of decisions(
        { id: "deny", action: "deny", path: { type: "exact", value: rulePath } },
        "example.com",
        requested,
      ))
        expect(result.matchedRuleId).toBe("fallback");
    }
    for (const requested of ["/%2561dmin", "/admin%2Fusers"]) {
      for (const result of decisions(
        { id: "deny", action: "deny", path: { type: "prefix", value: "/admin/" } },
        "example.com",
        requested,
      ))
        expect(result.matchedRuleId).toBe("fallback");
    }
  });

  it("keeps protocol, port, method, disabled and domain-only restrictions", () => {
    const rule: ProjectHttpPermissionRule = {
      id: "deny",
      action: "deny",
      hosts: [{ type: "exact", value: "EXAMPLE.com." }],
      protocols: ["https"],
      ports: [443],
      methods: ["GET"],
      path: { type: "exact", value: "/admin" },
    };
    expectMatch(rule, "example.com", "/%61dmin?sig=a%2Fb");
    for (const change of [
      { enabled: false },
      { ports: [80] },
      { methods: ["POST"] },
      { protocols: ["http"] as ("http" | "https")[] },
    ]) {
      for (const result of decisions({ ...rule, ...change }, "example.com", "/%61dmin")) {
        expect(result.matchedRuleId).toBe("fallback");
      }
    }
    expect(
      evaluateHttpPermissionLayer(
        { enabled: true, rules: [{ id: "fallback", action: "allow" }, rule] },
        { url: "https://example.com/%61dmin", method: "GET" },
        "global_external_proxy",
        true,
      ).matchedRuleId,
    ).toBe("fallback");
  });
});
