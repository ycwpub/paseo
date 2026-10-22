import {
  extractToolCommandHierarchy,
  type SecurityRequestTypeSummary,
  type SecurityToolRequestType,
} from "@getpaseo/protocol/messages";

const COMMAND_TOOL_NAMES = new Set(["bash", "exec_command", "shell", "shell_command", "terminal"]);

export interface SecurityRequestTypeTreeNode {
  id: string;
  label: string;
  count: number;
  latestSummary: SecurityRequestTypeSummary;
  requestType: SecurityToolRequestType;
  children: SecurityRequestTypeTreeNode[];
  summaries: SecurityRequestTypeSummary[];
}

export interface SecurityRequestTypeTree {
  commandNodes: SecurityRequestTypeTreeNode[];
  flatSummaries: SecurityRequestTypeSummary[];
}

function commandHierarchy(summary: SecurityRequestTypeSummary): string[] {
  const requestType = summary.requestType;
  if (
    requestType.kind !== "tool" ||
    !requestType.parameters ||
    !COMMAND_TOOL_NAMES.has(requestType.toolName.toLowerCase())
  ) {
    return [];
  }
  return extractToolCommandHierarchy(requestType.parameters);
}

function nodeId(requestType: SecurityToolRequestType, command: string): string {
  return ["command", requestType.provider, requestType.toolName, command].join("\u0000");
}

function createNode(
  summary: SecurityRequestTypeSummary,
  requestType: SecurityToolRequestType,
  command: string,
): SecurityRequestTypeTreeNode {
  return {
    id: nodeId(requestType, command),
    label: command,
    count: 0,
    latestSummary: summary,
    requestType: { ...requestType, parameters: command },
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
    const hierarchy = commandHierarchy(summary);
    if (hierarchy.length === 0 || summary.requestType.kind !== "tool") {
      flatSummaries.push(summary);
      continue;
    }

    let siblings = commandNodes;
    let current: SecurityRequestTypeTreeNode | null = null;
    for (const command of hierarchy) {
      const id = nodeId(summary.requestType, command);
      let node = siblings.find((candidate) => candidate.id === id);
      if (!node) {
        node = createNode(summary, summary.requestType, command);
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
