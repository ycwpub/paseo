import type { SecurityRequestTypeSummary } from "@getpaseo/protocol/messages";
import type {
  SecurityRequestTypeTree,
  SecurityRequestTypeTreeNode,
} from "./security-request-type-tree";

type TopLevelItem =
  | { kind: "node"; value: SecurityRequestTypeTreeNode }
  | { kind: "summary"; value: SecurityRequestTypeSummary };

export interface SecurityRequestTypeTreePage {
  tree: SecurityRequestTypeTree;
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

export function paginateSecurityRequestTypeTree(
  tree: SecurityRequestTypeTree,
  requestedPage: number,
  requestedPageSize: number,
): SecurityRequestTypeTreePage {
  const pageSize = Math.max(1, Math.floor(requestedPageSize));
  const items: TopLevelItem[] = [
    ...tree.commandNodes.map((value): TopLevelItem => ({ kind: "node", value })),
    ...tree.flatSummaries.map((value): TopLevelItem => ({ kind: "summary", value })),
  ];
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const page = Math.min(totalPages, Math.max(1, Math.floor(requestedPage)));
  const pageItems = items.slice((page - 1) * pageSize, page * pageSize);
  return {
    tree: {
      commandNodes: pageItems.flatMap((item) => (item.kind === "node" ? [item.value] : [])),
      flatSummaries: pageItems.flatMap((item) => (item.kind === "summary" ? [item.value] : [])),
    },
    page,
    pageSize,
    totalItems,
    totalPages,
  };
}
