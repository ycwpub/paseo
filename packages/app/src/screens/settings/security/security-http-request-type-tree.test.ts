import { describe, expect, it } from "vitest";
import type {
  SecurityHttpRequestType,
  SecurityRequestTypeSummary,
} from "@getpaseo/protocol/messages";
import { buildHttpRequestTypeTree } from "./security-http-request-type-tree";
import { paginateSecurityRequestTypeTree } from "./security-request-type-pagination";
import type { SecurityRequestTypeTreeNode } from "./security-request-type-tree";

function httpSummary(
  requestType: Partial<SecurityHttpRequestType>,
  summary: Partial<Omit<SecurityRequestTypeSummary, "requestType">> = {},
): SecurityRequestTypeSummary {
  return {
    requestType: {
      kind: "http",
      protocol: "https",
      host: "api.example.com",
      port: 443,
      method: "GET",
      path: "/v1/traecli",
      ...requestType,
    },
    count: 1,
    latestTimestamp: "2026-10-25T12:00:00.000Z",
    latestProjectId: null,
    latestProjectName: null,
    latestAllowed: true,
    ...summary,
  };
}

function child(node: SecurityRequestTypeTreeNode, label: string): SecurityRequestTypeTreeNode {
  const match = node.children.find((candidate) => candidate.label === label);
  expect(match, `Expected child ${label} of ${node.label}`).toBeDefined();
  return match!;
}

function allNodes(nodes: SecurityRequestTypeTreeNode[]): SecurityRequestTypeTreeNode[] {
  return nodes.flatMap((node) => [node, ...allNodes(node.children)]);
}

const PATH_CASES = [
  { path: "/v1/traecli", levels: ["/v1", "/v1/traecli"] },
  { path: "/v1//traecli", levels: ["/v1", "/v1/", "/v1//traecli"] },
  { path: "/v1/traecli/", levels: ["/v1", "/v1/traecli", "/v1/traecli/"] },
  {
    path: "/v1/traecli//",
    levels: ["/v1", "/v1/traecli", "/v1/traecli/", "/v1/traecli//"],
  },
  { path: "//v1/traecli", levels: ["/", "//v1", "//v1/traecli"] },
  { path: "/v1%2Ftraecli", levels: ["/v1%2Ftraecli"] },
  { path: "/v1%2ftraecli", levels: ["/v1%2ftraecli"] },
  { path: "/v1/%74raecli", levels: ["/v1", "/v1/%74raecli"] },
];

describe("HTTP request type tree", () => {
  it("merges shared cumulative paths with sibling method leaves", () => {
    const tree = buildHttpRequestTypeTree([
      httpSummary({ method: "POST" }),
      httpSummary({ method: "GET" }),
    ]);

    expect(tree.flatSummaries).toEqual([]);
    expect(tree.commandNodes).toHaveLength(1);
    const root = tree.commandNodes[0]!;
    expect(root.label).toBe("https://api.example.com:443");
    expect(root.children.map((node) => node.label)).toEqual(["/v1"]);
    const v1 = child(root, "/v1");
    expect(v1.children.map((node) => node.label)).toEqual(["/v1/traecli"]);
    const path = child(v1, "/v1/traecli");
    expect(path.children.map((node) => node.label)).toEqual(["GET", "POST"]);
    expect(child(path, "POST")).toMatchObject({
      requestType: {
        kind: "http",
        protocol: "https",
        host: "api.example.com",
        port: 443,
        method: "POST",
        path: "/v1/traecli",
      },
      children: [],
    });
  });

  it("places CONNECT directly under its host without a synthetic slash path", () => {
    const tree = buildHttpRequestTypeTree([
      httpSummary({ method: "CONNECT", path: "/" }),
      httpSummary({ method: "GET", path: "/v1" }),
    ]);
    const root = tree.commandNodes[0]!;

    expect(root.children.map((node) => node.label)).toEqual(["/v1", "CONNECT"]);
    expect(child(root, "CONNECT")).toMatchObject({
      httpRuleScope: "host",
      requestType: { method: "CONNECT", path: "/" },
      children: [],
      summaries: [],
      ruleEligible: true,
    });
    expect(child(child(root, "/v1"), "GET").httpRuleScope).toBe("exact");
  });

  it("aggregates counts and latest summary across every descendant", () => {
    const older = httpSummary(
      { method: "GET" },
      { count: 2, latestTimestamp: "2026-10-25T11:00:00.000Z" },
    );
    const latest = httpSummary(
      { method: "POST" },
      {
        count: 3,
        latestTimestamp: "2026-10-25T14:00:00.000Z",
        latestProjectId: "project-latest",
        latestProjectName: "Latest Project",
        latestAllowed: false,
      },
    );
    const duplicateMethod = httpSummary(
      { method: "GET" },
      { count: 5, latestTimestamp: "2026-10-25T13:00:00.000Z" },
    );
    const terminal = httpSummary(
      { path: "/v1", method: "DELETE" },
      { count: 7, latestTimestamp: "2026-10-25T12:00:00.000Z" },
    );
    const connect = httpSummary(
      { method: "CONNECT", path: "/" },
      { count: 11, latestTimestamp: "2026-10-25T10:00:00.000Z" },
    );
    const root = buildHttpRequestTypeTree([older, latest, duplicateMethod, terminal, connect])
      .commandNodes[0]!;
    const v1 = child(root, "/v1");
    const path = child(v1, "/v1/traecli");
    const get = child(path, "GET");

    expect(root.count).toBe(28);
    expect(v1.count).toBe(17);
    expect(path.count).toBe(10);
    expect(get.count).toBe(7);
    expect(child(path, "POST").count).toBe(3);
    expect(child(v1, "DELETE").count).toBe(7);
    expect(child(root, "CONNECT").count).toBe(11);
    expect(root.latestSummary).toBe(latest);
    expect(v1.latestSummary).toBe(latest);
    expect(path.latestSummary).toBe(latest);
    expect(get.latestSummary).toBe(duplicateMethod);
    expect(child(path, "POST").latestSummary).toBe(latest);
    expect(child(v1, "DELETE").latestSummary).toBe(terminal);
    expect(child(root, "CONNECT").latestSummary).toBe(connect);
  });

  it("keeps a terminal method alongside deeper paths and separate segment siblings", () => {
    const tree = buildHttpRequestTypeTree([
      httpSummary({ path: "/v1/traecli", method: "POST" }),
      httpSummary({ path: "/v10" }),
      httpSummary({ path: "/v1" }),
    ]);
    const root = tree.commandNodes[0]!;
    const v1 = child(root, "/v1");

    expect(root.children.map((node) => node.label)).toEqual(["/v1", "/v10"]);
    expect(v1.children.map((node) => node.label)).toEqual(["/v1/traecli", "GET"]);
    expect(child(v1, "GET")).toMatchObject({
      httpRuleScope: "exact",
      requestType: { path: "/v1", method: "GET" },
      children: [],
    });
    expect(child(child(v1, "/v1/traecli"), "POST")).toMatchObject({
      requestType: { path: "/v1/traecli", method: "POST" },
      children: [],
    });
    expect(child(root, "/v10").count).toBe(1);
    expect(v1.count).toBe(2);
  });

  it("uses host, prefix, and exact scopes without duplicate summary rows", () => {
    const tree = buildHttpRequestTypeTree([
      httpSummary({ method: "GET" }),
      httpSummary({ method: "POST" }),
      httpSummary({ method: "CONNECT", path: "/" }),
    ]);
    const root = tree.commandNodes[0]!;
    const v1 = child(root, "/v1");
    const path = child(v1, "/v1/traecli");

    expect(root).toMatchObject({
      httpRuleScope: "host",
      requestType: { protocol: "https", host: "api.example.com", port: 443 },
    });
    expect(v1).toMatchObject({
      httpRuleScope: "prefix",
      requestType: { path: "/v1" },
    });
    expect(path).toMatchObject({
      httpRuleScope: "prefix",
      requestType: { path: "/v1/traecli" },
    });
    expect(child(path, "GET").httpRuleScope).toBe("exact");
    expect(child(path, "POST").httpRuleScope).toBe("exact");
    for (const node of allNodes(tree.commandNodes)) {
      expect(node.ruleEligible).toBe(true);
      expect(node.summaries).toEqual([]);
    }
  });

  it("keeps a slash path for regular HTTP requests beside CONNECT", () => {
    const root = buildHttpRequestTypeTree([
      httpSummary({ method: "CONNECT", path: "/" }),
      httpSummary({ method: "POST", path: "/" }),
      httpSummary({ method: "GET", path: "/" }),
    ]).commandNodes[0]!;

    expect(root.children.map((node) => node.label)).toEqual(["/", "CONNECT"]);
    const slash = child(root, "/");
    expect(slash).toMatchObject({
      httpRuleScope: "prefix",
      count: 2,
      requestType: { path: "/" },
    });
    expect(slash.children.map((node) => node.label)).toEqual(["GET", "POST"]);
    expect(child(slash, "GET")).toMatchObject({
      httpRuleScope: "exact",
      requestType: { path: "/", method: "GET" },
      count: 1,
    });
    expect(child(root, "CONNECT").count).toBe(1);
    expect(root.count).toBe(3);
  });

  it.each(PATH_CASES)("preserves distinct raw path $path", ({ path, levels }) => {
    const summaries = PATH_CASES.map((entry) => httpSummary({ path: entry.path }));
    const tree = buildHttpRequestTypeTree(summaries);
    let node = tree.commandNodes[0]!;
    for (const level of levels) {
      node = child(node, level);
      expect(node).toMatchObject({
        httpRuleScope: "prefix",
        requestType: { path: level },
      });
    }

    const method = child(node, "GET");
    expect(method).toMatchObject({
      httpRuleScope: "exact",
      requestType: { path, method: "GET" },
      count: 1,
      children: [],
      summaries: [],
    });
    const methods = allNodes(tree.commandNodes).filter((entry) => entry.httpRuleScope === "exact");
    expect(methods).toHaveLength(PATH_CASES.length);
    expect(new Set(methods.map((entry) => entry.id)).size).toBe(PATH_CASES.length);
    expect(tree.commandNodes[0]!.count).toBe(PATH_CASES.length);
  });

  it("merges lowercase host identity while isolating protocols, ports, and other hosts", () => {
    const tree = buildHttpRequestTypeTree([
      httpSummary({ host: "API.EXAMPLE.COM" }, { count: 2 }),
      httpSummary({ host: "api.example.com" }, { count: 3 }),
      httpSummary({ protocol: "http", port: 443 }, { count: 5 }),
      httpSummary({ port: 8443 }, { count: 7 }),
      httpSummary({ host: "other.example.com" }, { count: 11 }),
    ]);

    expect(tree.commandNodes.map((node) => [node.label, node.count])).toEqual([
      ["http://api.example.com:443", 5],
      ["https://api.example.com:443", 5],
      ["https://api.example.com:8443", 7],
      ["https://other.example.com:443", 11],
    ]);
    const nodes = allNodes(tree.commandNodes);
    expect(new Set(nodes.map((node) => node.id)).size).toBe(nodes.length);
    expect(tree.commandNodes.map((node) => node.requestType)).toMatchObject([
      { protocol: "http", host: "api.example.com", port: 443 },
      { protocol: "https", host: "api.example.com", port: 443 },
      { protocol: "https", host: "api.example.com", port: 8443 },
      { protocol: "https", host: "other.example.com", port: 443 },
    ]);
    for (const root of tree.commandNodes) {
      expect(child(child(root, "/v1"), "/v1/traecli").count).toBe(root.count);
    }
  });

  it("sorts root, path, and method identities independently of input order", () => {
    const summaries = [
      httpSummary({ host: "z.example.com" }),
      httpSummary({ path: "/z", method: "POST" }),
      httpSummary({ path: "/a/z", method: "PUT" }),
      httpSummary({ path: "/a/b", method: "POST" }),
      httpSummary({ path: "/a/b", method: "GET" }),
      httpSummary({ path: "/a/b", method: "DELETE" }),
      httpSummary({ host: "a.example.com" }),
    ];
    const tree = buildHttpRequestTypeTree(summaries);
    const reversed = buildHttpRequestTypeTree(summaries.toReversed());
    function identity(node: SecurityRequestTypeTreeNode) {
      return {
        id: node.id,
        label: node.label,
        count: node.count,
        children: node.children.map((entry) => entry.id),
      };
    }

    expect(allNodes(tree.commandNodes).map(identity)).toEqual(
      allNodes(reversed.commandNodes).map(identity),
    );
    expect(tree.commandNodes.map((node) => node.label)).toEqual([
      "https://a.example.com:443",
      "https://api.example.com:443",
      "https://z.example.com:443",
    ]);
    const root = tree.commandNodes[1]!;
    expect(root.children.map((node) => node.label)).toEqual(["/a", "/z"]);
    const a = child(root, "/a");
    expect(a.children.map((node) => node.label)).toEqual(["/a/b", "/a/z"]);
    expect(child(a, "/a/b").children.map((node) => node.label)).toEqual(["DELETE", "GET", "POST"]);
  });

  it("paginates by host roots with their entire subtree intact", () => {
    const tree = buildHttpRequestTypeTree([
      httpSummary({ host: "b.example.com", path: "/v1/traecli", method: "POST" }),
      httpSummary({ host: "a.example.com", path: "/v1" }),
      httpSummary({ host: "a.example.com", path: "/v1/traecli", method: "POST" }),
      httpSummary({ host: "a.example.com", method: "CONNECT", path: "/" }),
      httpSummary({ host: "b.example.com", path: "/v1/traecli" }),
    ]);
    const first = paginateSecurityRequestTypeTree(tree, 1, 1);
    const second = paginateSecurityRequestTypeTree(tree, 2, 1);

    expect(first).toMatchObject({ page: 1, pageSize: 1, totalItems: 2, totalPages: 2 });
    expect(second).toMatchObject({ page: 2, pageSize: 1, totalItems: 2, totalPages: 2 });
    expect(first.tree.commandNodes).toEqual([tree.commandNodes[0]]);
    expect(second.tree.commandNodes).toEqual([tree.commandNodes[1]]);
    expect(first.tree.commandNodes[0]).toBe(tree.commandNodes[0]);
    expect(second.tree.commandNodes[0]).toBe(tree.commandNodes[1]);
    expect(first.tree.flatSummaries).toEqual([]);
    expect(second.tree.flatSummaries).toEqual([]);
    expect(allNodes(first.tree.commandNodes).map((node) => node.label)).toEqual([
      "https://a.example.com:443",
      "/v1",
      "/v1/traecli",
      "POST",
      "GET",
      "CONNECT",
    ]);
    expect(allNodes(second.tree.commandNodes).map((node) => node.label)).toEqual([
      "https://b.example.com:443",
      "/v1",
      "/v1/traecli",
      "GET",
      "POST",
    ]);
  });

  it("returns empty trees and preserves non-HTTP summaries in the flat section", () => {
    const tool: SecurityRequestTypeSummary = {
      ...httpSummary({}),
      requestType: { kind: "tool", provider: "claude", toolName: "Read" },
    };
    expect(buildHttpRequestTypeTree([])).toEqual({ commandNodes: [], flatSummaries: [] });
    expect(buildHttpRequestTypeTree([tool])).toEqual({
      commandNodes: [],
      flatSummaries: [tool],
    });
    const mixed = buildHttpRequestTypeTree([tool, httpSummary({})]);
    expect(mixed.flatSummaries).toEqual([tool]);
    expect(mixed.flatSummaries[0]).toBe(tool);
    expect(mixed.commandNodes).toHaveLength(1);
    expect(mixed.commandNodes[0]!.count).toBe(1);
  });
});
