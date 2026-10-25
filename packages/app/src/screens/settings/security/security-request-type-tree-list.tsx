/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Tree rows bind expand and rule actions to node identities. */
import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { SecurityRequestType, SecurityRequestTypeSummary } from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { settingsStyles } from "@/styles/settings";
import { securityRequestTypeLabel } from "./security-request-history-model";
import type {
  SecurityRequestTypeTree,
  SecurityRequestTypeTreeNode,
} from "./security-request-type-tree";

export interface SecurityRequestTypeTreeListProps {
  tree: SecurityRequestTypeTree;
  actionDisabled: boolean;
  ignoredNodeIds: ReadonlySet<string>;
  ignoreChildrenDisabled: boolean;
  projectLabel(summary: SecurityRequestTypeSummary): string | null;
  onAddRule(
    action: "allow" | "deny",
    requestType: SecurityRequestType,
    httpScope?: SecurityRequestTypeTreeNode["httpRuleScope"],
  ): void;
  onSetIgnoreChildren(nodeId: string, ignored: boolean): void;
}

function formatTimestamp(value: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function RequestResult({ allowed }: { allowed: boolean }) {
  return (
    <Text style={allowed ? styles.allowed : styles.denied}>{allowed ? "已允许" : "已拦截"}</Text>
  );
}

function RuleActions(props: {
  label: string;
  requestType: SecurityRequestType;
  disabled: boolean;
  httpScope?: SecurityRequestTypeTreeNode["httpRuleScope"];
  onAddRule: SecurityRequestTypeTreeListProps["onAddRule"];
}) {
  return (
    <View style={styles.actions}>
      <Button
        size="sm"
        variant="outline"
        disabled={props.disabled}
        accessibilityLabel={`将 ${props.label} 加入白名单`}
        onPress={() => props.onAddRule("allow", props.requestType, props.httpScope)}
      >
        加入白名单
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={props.disabled}
        accessibilityLabel={`将 ${props.label} 加入黑名单`}
        onPress={() => props.onAddRule("deny", props.requestType, props.httpScope)}
      >
        加入黑名单
      </Button>
    </View>
  );
}

function SummaryMetadata(props: {
  summary: SecurityRequestTypeSummary;
  count: number;
  projectLabel: string | null;
}) {
  return (
    <Text style={settingsStyles.rowHint}>
      {props.count} 次 · 最近 {formatTimestamp(props.summary.latestTimestamp)}
      {props.projectLabel ? ` · ${props.projectLabel}` : ""}
    </Text>
  );
}

function FlatSummaryRow(props: {
  summary: SecurityRequestTypeSummary;
  actionDisabled: boolean;
  projectLabel: string | null;
  onAddRule(action: "allow" | "deny", requestType: SecurityRequestType): void;
}) {
  const label = securityRequestTypeLabel(props.summary.requestType);
  return (
    <View style={styles.row}>
      <View style={styles.copy}>
        <Text selectable style={settingsStyles.rowTitle}>
          {label}
        </Text>
        <SummaryMetadata
          summary={props.summary}
          count={props.summary.count}
          projectLabel={props.projectLabel}
        />
      </View>
      <RequestResult allowed={props.summary.latestAllowed} />
      <RuleActions
        label={label}
        requestType={props.summary.requestType}
        disabled={props.actionDisabled}
        onAddRule={props.onAddRule}
      />
    </View>
  );
}

function treeRuleLabel(node: SecurityRequestTypeTreeNode): string {
  if (node.requestType.kind !== "http") return node.label;
  if (node.label === node.requestType.method.toUpperCase())
    return securityRequestTypeLabel(node.requestType);
  const origin = `${node.requestType.protocol}://${node.requestType.host}:${node.requestType.port}`;
  return node.httpRuleScope === "host" ? origin : `${origin}${node.requestType.path}`;
}

function CommandNodeRow(props: {
  node: SecurityRequestTypeTreeNode;
  collapsed: ReadonlySet<string>;
  actionDisabled: boolean;
  ignoredNodeIds: ReadonlySet<string>;
  ignoreChildrenDisabled: boolean;
  projectLabel(summary: SecurityRequestTypeSummary): string | null;
  onToggle(nodeId: string): void;
  onAddRule: SecurityRequestTypeTreeListProps["onAddRule"];
  onSetIgnoreChildren(nodeId: string, ignored: boolean): void;
}) {
  const hasDescendants = props.node.children.length > 0 || props.node.summaries.length > 0;
  const ignoresChildren = props.ignoredNodeIds.has(props.node.id);
  const isCollapsed = props.collapsed.has(props.node.id);
  const leafSummaries = props.node.summaries.filter(
    (summary) =>
      summary.requestType.kind !== "tool" || summary.requestType.parameters !== props.node.label,
  );

  return (
    <View>
      <View style={styles.row}>
        <View style={styles.treeToggle}>
          {hasDescendants && !ignoresChildren ? (
            <Button
              size="sm"
              variant="ghost"
              accessibilityLabel={`${isCollapsed ? "展开" : "折叠"} ${props.node.label}`}
              onPress={() => props.onToggle(props.node.id)}
            >
              {isCollapsed ? "▶" : "▼"}
            </Button>
          ) : null}
        </View>
        <View style={styles.copy}>
          <Text selectable style={styles.commandTitle}>
            {props.node.label}
          </Text>
          <SummaryMetadata
            summary={props.node.latestSummary}
            count={props.node.count}
            projectLabel={props.projectLabel(props.node.latestSummary)}
          />
        </View>
        <RequestResult allowed={props.node.latestSummary.latestAllowed} />
        {props.node.ruleEligible ? (
          <RuleActions
            label={treeRuleLabel(props.node)}
            requestType={props.node.requestType}
            httpScope={props.node.httpRuleScope}
            disabled={props.actionDisabled}
            onAddRule={props.onAddRule}
          />
        ) : null}
        {hasDescendants || ignoresChildren ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={props.ignoreChildrenDisabled}
            onPress={() => props.onSetIgnoreChildren(props.node.id, !ignoresChildren)}
          >
            {ignoresChildren ? "恢复子节点" : "删除并忽略子节点"}
          </Button>
        ) : null}
      </View>
      {ignoresChildren ? (
        <View style={styles.originalRequest}>
          <Text style={settingsStyles.rowHint}>
            {props.node.requestType.kind === "http"
              ? "原始请求（最近一次）"
              : "原始指令（最近一次）"}
          </Text>
          <Text selectable style={styles.originalInstruction}>
            {securityRequestTypeLabel(props.node.latestSummary.requestType)}
          </Text>
        </View>
      ) : null}
      {!isCollapsed && !ignoresChildren ? (
        <View style={styles.childGroup}>
          {props.node.children.map((child) => (
            <CommandNodeRow
              key={child.id}
              node={child}
              collapsed={props.collapsed}
              actionDisabled={props.actionDisabled}
              ignoredNodeIds={props.ignoredNodeIds}
              ignoreChildrenDisabled={props.ignoreChildrenDisabled}
              projectLabel={props.projectLabel}
              onToggle={props.onToggle}
              onAddRule={props.onAddRule}
              onSetIgnoreChildren={props.onSetIgnoreChildren}
            />
          ))}
          {leafSummaries.map((summary) => (
            <FlatSummaryRow
              key={securityRequestTypeLabel(summary.requestType)}
              summary={summary}
              actionDisabled={props.actionDisabled}
              projectLabel={props.projectLabel(summary)}
              onAddRule={props.onAddRule}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

export function SecurityRequestTypeTreeList(props: SecurityRequestTypeTreeListProps) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggle = useCallback((nodeId: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  }, []);

  return (
    <View>
      {props.tree.commandNodes.map((node) => (
        <CommandNodeRow
          key={node.id}
          node={node}
          collapsed={collapsed}
          actionDisabled={props.actionDisabled}
          ignoredNodeIds={props.ignoredNodeIds}
          ignoreChildrenDisabled={props.ignoreChildrenDisabled}
          projectLabel={props.projectLabel}
          onToggle={toggle}
          onAddRule={props.onAddRule}
          onSetIgnoreChildren={props.onSetIgnoreChildren}
        />
      ))}
      {props.tree.flatSummaries.map((summary) => (
        <FlatSummaryRow
          key={securityRequestTypeLabel(summary.requestType)}
          summary={summary}
          actionDisabled={props.actionDisabled}
          projectLabel={props.projectLabel(summary)}
          onAddRule={props.onAddRule}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    alignItems: "center",
    borderTopColor: theme.colors.border,
    borderTopWidth: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
    padding: theme.spacing[3],
  },
  treeToggle: {
    width: 32,
  },
  copy: {
    flex: 1,
    gap: theme.spacing[1],
    minWidth: 220,
  },
  commandTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  actions: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  childGroup: {
    borderLeftColor: theme.colors.border,
    borderLeftWidth: 2,
    marginLeft: theme.spacing[3],
    paddingLeft: theme.spacing[3],
  },
  originalRequest: {
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.md,
    gap: theme.spacing[2],
    marginHorizontal: theme.spacing[3],
    marginBottom: theme.spacing[3],
    padding: theme.spacing[3],
  },
  originalInstruction: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
    flexShrink: 1,
  },
  allowed: {
    color: theme.colors.success,
    fontSize: theme.fontSize.sm,
  },
  denied: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
  },
}));
