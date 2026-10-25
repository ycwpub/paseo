import type {
  SecurityHttpRequestType,
  SecurityRequestTypeSummary,
} from "@getpaseo/protocol/messages";
import type {
  SecurityRequestTypeTree,
  SecurityRequestTypeTreeNode,
} from "./security-request-type-tree";

interface HttpHierarchyLevel {
  id: string;
  label: string;
  requestType: SecurityHttpRequestType;
  httpRuleScope: NonNullable<SecurityRequestTypeTreeNode["httpRuleScope"]>;
}

function httpHierarchy(requestType: SecurityHttpRequestType): HttpHierarchyLevel[] {
  const normalized = {
    ...requestType,
    host: requestType.host.toLowerCase(),
    method: requestType.method.toUpperCase(),
  };
  const rootId = ["http-host", normalized.protocol, normalized.host, normalized.port].join(
    "\u0000",
  );
  const levels: HttpHierarchyLevel[] = [
    {
      id: rootId,
      label: `${normalized.protocol}://${normalized.host}:${normalized.port}`,
      requestType: { ...normalized, path: "/" },
      httpRuleScope: "host",
    },
  ];

  if (normalized.method === "CONNECT") {
    levels.push({
      id: [rootId, "method", "CONNECT"].join("\u0000"),
      label: "CONNECT",
      requestType: normalized,
      httpRuleScope: "host",
    });
    return levels;
  }

  // Empty segments carry repeated and trailing slashes; never normalize or decode them.
  let path = "";
  for (const segment of normalized.path.slice(1).split("/")) {
    path += `/${segment}`;
    levels.push({
      id: [rootId, "path", path].join("\u0000"),
      label: path,
      requestType: { ...normalized, path },
      httpRuleScope: "prefix",
    });
  }
  levels.push({
    id: [rootId, "method", normalized.path, normalized.method].join("\u0000"),
    label: normalized.method,
    requestType: normalized,
    httpRuleScope: "exact",
  });
  return levels;
}

function sortNodes(nodes: SecurityRequestTypeTreeNode[]): void {
  nodes.sort((left, right) => left.label.localeCompare(right.label));
  for (const node of nodes) {
    sortNodes(node.children);
  }
}

export function buildHttpRequestTypeTree(
  summaries: readonly SecurityRequestTypeSummary[],
): SecurityRequestTypeTree {
  const commandNodes: SecurityRequestTypeTreeNode[] = [];
  const flatSummaries: SecurityRequestTypeSummary[] = [];
  const nodes = new Map<string, SecurityRequestTypeTreeNode>();

  for (const summary of summaries) {
    if (summary.requestType.kind !== "http") {
      flatSummaries.push(summary);
      continue;
    }

    let siblings = commandNodes;
    for (const level of httpHierarchy(summary.requestType)) {
      let node = nodes.get(level.id);
      if (!node) {
        node = {
          ...level,
          ruleEligible: true,
          count: 0,
          latestSummary: summary,
          children: [],
          summaries: [],
        };
        nodes.set(level.id, node);
        siblings.push(node);
      }
      node.count += summary.count;
      if (summary.latestTimestamp > node.latestSummary.latestTimestamp) {
        node.latestSummary = summary;
      }
      siblings = node.children;
    }
  }

  sortNodes(commandNodes);
  return { commandNodes, flatSummaries };
}
