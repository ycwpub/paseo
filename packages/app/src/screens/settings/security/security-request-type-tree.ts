import {
  extractToolCommandHierarchy,
  type SecurityRequestType,
  type SecurityRequestTypeSummary,
  type SecurityToolRequestType,
} from "@getpaseo/protocol/messages";

const COMMAND_TOOL_NAMES = new Set(["bash", "exec_command", "shell", "shell_command", "terminal"]);

export interface SecurityRequestTypeTreeNode {
  id: string;
  label: string;
  ruleEligible: boolean;
  count: number;
  latestSummary: SecurityRequestTypeSummary;
  requestType: SecurityRequestType;
  httpRuleScope?: "host" | "prefix" | "exact";
  children: SecurityRequestTypeTreeNode[];
  summaries: SecurityRequestTypeSummary[];
}

export interface SecurityRequestTypeTree {
  commandNodes: SecurityRequestTypeTreeNode[];
  flatSummaries: SecurityRequestTypeSummary[];
}

interface RequestTypeHierarchyLevel {
  id: string;
  label: string;
  ruleEligible: boolean;
  requestType: SecurityToolRequestType;
}

function requestTypeHierarchy(summary: SecurityRequestTypeSummary): RequestTypeHierarchyLevel[] {
  const requestType = summary.requestType;
  if (requestType.kind !== "tool" || !requestType.parameters) return [];
  if (COMMAND_TOOL_NAMES.has(requestType.toolName.toLowerCase())) {
    return extractToolCommandHierarchy(requestType.parameters).map((command) => ({
      id: ["command", requestType.provider, requestType.toolName, command].join("\u0000"),
      label: command,
      ruleEligible: true,
      requestType: { ...requestType, parameters: command },
    }));
  }
  return [
    {
      id: ["provider", requestType.provider].join("\u0000"),
      label: requestType.provider,
      ruleEligible: false,
      requestType: {
        kind: "tool",
        provider: requestType.provider,
        toolName: "*",
      },
    },
    {
      id: ["tool", requestType.provider, requestType.toolName].join("\u0000"),
      label: `${requestType.provider} ${requestType.toolName}`,
      ruleEligible: true,
      requestType: {
        kind: "tool",
        provider: requestType.provider,
        toolName: requestType.toolName,
      },
    },
  ];
}

function createNode(
  summary: SecurityRequestTypeSummary,
  level: RequestTypeHierarchyLevel,
): SecurityRequestTypeTreeNode {
  return {
    id: level.id,
    label: level.label,
    ruleEligible: level.ruleEligible,
    count: 0,
    latestSummary: summary,
    requestType: level.requestType,
    children: [],
    summaries: [],
  };
}

function addSummaryToNode(node: SecurityRequestTypeTreeNode, summary: SecurityRequestTypeSummary) {
  node.count += summary.count;
  if (summary.latestTimestamp > node.latestSummary.latestTimestamp) {
    node.latestSummary = summary;
  }
}

function sortNodes(nodes: SecurityRequestTypeTreeNode[]): void {
  nodes.sort((left, right) => left.label.localeCompare(right.label));
  for (const node of nodes) {
    sortNodes(node.children);
    node.summaries.sort((left, right) => right.latestTimestamp.localeCompare(left.latestTimestamp));
  }
}

export function buildSecurityRequestTypeTree(
  summaries: readonly SecurityRequestTypeSummary[],
): SecurityRequestTypeTree {
  const commandNodes: SecurityRequestTypeTreeNode[] = [];
  const flatSummaries: SecurityRequestTypeSummary[] = [];

  for (const summary of summaries) {
    const hierarchy = requestTypeHierarchy(summary);
    if (hierarchy.length === 0 || summary.requestType.kind !== "tool") {
      flatSummaries.push(summary);
      continue;
    }

    let siblings = commandNodes;
    let current: SecurityRequestTypeTreeNode | null = null;
    for (const level of hierarchy) {
      let node = siblings.find((candidate) => candidate.id === level.id);
      if (!node) {
        node = createNode(summary, level);
        siblings.push(node);
      }
      addSummaryToNode(node, summary);
      current = node;
      siblings = node.children;
    }
    current?.summaries.push(summary);
  }

  sortNodes(commandNodes);
  return { commandNodes, flatSummaries };
}

function applyIgnoredChildNodesToNode(
  node: SecurityRequestTypeTreeNode,
  ignoredNodeIds: ReadonlySet<string>,
): SecurityRequestTypeTreeNode {
  if (ignoredNodeIds.has(node.id)) {
    return { ...node, children: [], summaries: [] };
  }
  return {
    ...node,
    children: node.children.map((child) => applyIgnoredChildNodesToNode(child, ignoredNodeIds)),
    summaries: [...node.summaries],
  };
}

export function applyIgnoredChildNodes(
  tree: SecurityRequestTypeTree,
  ignoredNodeIds: ReadonlySet<string>,
): SecurityRequestTypeTree {
  return {
    commandNodes: tree.commandNodes.map((node) =>
      applyIgnoredChildNodesToNode(node, ignoredNodeIds),
    ),
    flatSummaries: [...tree.flatSummaries],
  };
}
