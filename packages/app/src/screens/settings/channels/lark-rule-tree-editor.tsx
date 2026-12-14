import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { ChevronDown, ChevronRight } from "lucide-react-native";
import type {
  LarkDirectoryChat,
  LarkDirectoryUser,
  LarkRuleTree,
  LarkSubstituteAudienceConversationRule,
  LarkSubstituteAudienceUserRule,
  LarkSubstituteMessageRule,
} from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { settingsStyles } from "@/styles/settings";
import {
  ConversationRuleRow,
  UserRuleRow,
  MessageRuleRow,
  optionDisplay,
} from "./lark-substitute-rule-list-editor";
import {
  createLarkRuleTreeNode,
  LARK_RULE_TREE_FORM_MAX_DEPTH,
  LARK_RULE_TREE_FORM_MAX_NODES,
} from "./lark-rule-tree-form-model";
import { getLarkSubstituteRuleListOptions } from "./lark-substitute-rule-list-options";
import {
  findLarkDirectoryChat,
  formatLarkChatIdentity,
  formatLarkUserOpenId,
  findLarkRuleBot,
  formatLarkBotIdentity,
  type LarkRuleBot,
} from "./lark-directory-format";

const TYPE_OPTIONS: SelectFieldOption<LarkRuleTree["type"]>[] = [
  { id: "or", value: "or", label: "或" },
  { id: "and", value: "and", label: "且" },
  { id: "leaf", value: "leaf", label: "叶子" },
];
const PARENT_DIALOG_HEADER = { title: "添加父节点" };
const SCOPE_OPTIONS: SelectFieldOption<"conversation" | "user">[] = [
  { id: "conversation", value: "conversation", label: "会话" },
  { id: "user", value: "user", label: "用户/机器人" },
];
const ALL_SCOPE_OPTIONS: SelectFieldOption<"conversation" | "user" | "message">[] = [
  ...SCOPE_OPTIONS,
  { id: "message", value: "message", label: "消息" },
];
const EMPTY_USERS: LarkDirectoryUser[] = [];
const EMPTY_CHATS: LarkDirectoryChat[] = [];
const resolveNoUsers = async (): Promise<LarkDirectoryUser[]> => [];
const resolveNoChats = async (): Promise<LarkDirectoryChat[]> => [];

function ruleIdentitySummary(
  node: Extract<LarkRuleTree, { type: "leaf" }>,
  context: EditorContext,
): string | null {
  if (node.scope === "conversation" && node.rule.type === "group") {
    const chat = findLarkDirectoryChat(
      context.chats ?? EMPTY_CHATS,
      context.appId,
      node.rule.chatId,
    );
    return formatLarkChatIdentity({
      name: chat?.name && chat.name !== node.rule.chatId ? chat.name : node.rule.name,
      chatId: node.rule.chatId,
    });
  }
  if (
    node.scope === "user" &&
    (node.rule.type === "user_open_id" ||
      node.rule.type === "user_name" ||
      node.rule.type === "user_email") &&
    node.rule.openId
  ) {
    return formatLarkUserOpenId(
      context.users ?? EMPTY_USERS,
      context.appId,
      node.rule.openId,
      node.rule.name,
    );
  }
  if (node.scope === "user" && (node.rule.type === "bot_app_id" || node.rule.type === "bot_name")) {
    const bot = findLarkRuleBot(context.bots ?? [], node.rule);
    if (bot) return formatLarkBotIdentity(bot);
  }
  return null;
}

function conditionSummary(node: LarkRuleTree, context: EditorContext): string {
  if (node.type !== "leaf") {
    return `${node.type === "or" ? "或" : "且"} · ${node.children.length} 个子条件`;
  }
  const { rule } = node;
  const options = getLarkSubstituteRuleListOptions()[node.scope];
  const label =
    options.find((option) => option.value === rule.type)?.label ??
    (rule.type === "user_email" ? "用户邮箱" : rule.type);
  const detail =
    ruleIdentitySummary(node, context) ??
    [
      "name" in rule ? rule.name : null,
      "value" in rule ? rule.value : null,
      "pattern" in rule ? rule.pattern : null,
      "description" in rule ? rule.description : null,
      "script" in rule ? rule.script : null,
      "email" in rule ? rule.email : null,
      "openId" in rule ? rule.openId : null,
      "chatId" in rule ? rule.chatId : null,
      "appId" in rule ? rule.appId : null,
    ].find((value) => value?.trim());
  return detail ? `${label}：${detail.trim().replace(/\s+/g, " ")}` : label;
}

interface EditorContext {
  stage: "audience" | "message" | "all";
  appId?: string;
  users?: readonly LarkDirectoryUser[];
  chats?: readonly LarkDirectoryChat[];
  bots?: readonly LarkRuleBot[];
  resolveUsers?: (appId: string, emails: string[]) => Promise<LarkDirectoryUser[]>;
  resolveChats?: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
  disabled?: boolean;
  groupOnly?: boolean;
  inputSupported?: boolean;
  renderLeaf?: (
    node: Extract<LarkRuleTree, { type: "leaf" }>,
    onChange: (node: LarkRuleTree) => void,
    disabled: boolean,
  ) => ReactNode;
}

interface CollapseState {
  collapsedNodes: Readonly<Record<string, boolean>>;
  onToggleCollapsed: (id: string) => void;
}

function AddCondition({
  context,
  child = false,
  disabled,
  onAdd,
}: {
  context: EditorContext;
  child?: boolean;
  disabled: boolean;
  onAdd: (node: LarkRuleTree) => void;
}) {
  const [type, setType] = useState<LarkRuleTree["type"]>("leaf");
  const add = useCallback(
    () =>
      onAdd(
        createLarkRuleTreeNode(type, context.stage === "audience" ? "conversation" : "message"),
      ),
    [context.stage, onAdd, type],
  );
  return (
    <View style={styles.actions}>
      <SelectField
        field={false}
        label={child ? "子条件类型" : "新条件类型"}
        value={type}
        selectedDisplay={optionDisplay(TYPE_OPTIONS, type)}
        options={TYPE_OPTIONS}
        onChange={setType}
        disabled={disabled}
        placeholder="选择条件类型"
        emptyText="暂无条件类型"
      />
      <Button size="sm" variant="outline" disabled={disabled} onPress={add}>
        {child ? "添加子条件" : "添加条件"}
      </Button>
    </View>
  );
}

function LeafFields({
  node,
  context,
  onChange,
}: {
  node: Extract<LarkRuleTree, { type: "leaf" }>;
  context: EditorContext;
  onChange: (node: LarkRuleTree) => void;
}) {
  const changeScope = useCallback(
    (scope: "conversation" | "user" | "message") => {
      const next = createLarkRuleTreeNode("leaf", scope);
      onChange({ ...next, id: node.id });
    },
    [node.id, onChange],
  );
  const changeConversation = useCallback(
    (rule: LarkSubstituteAudienceConversationRule) =>
      onChange({ id: node.id, type: "leaf", scope: "conversation", rule }),
    [node.id, onChange],
  );
  const changeUser = useCallback(
    (rule: LarkSubstituteAudienceUserRule) =>
      onChange({ id: node.id, type: "leaf", scope: "user", rule }),
    [node.id, onChange],
  );
  const changeMessage = useCallback(
    (rules: LarkSubstituteMessageRule[]) => {
      if (rules[0]) onChange({ id: node.id, type: "leaf", scope: "message", rule: rules[0] });
    },
    [node.id, onChange],
  );
  return (
    <View style={styles.section}>
      {context.stage === "all" || (context.stage === "audience" && node.scope !== "message") ? (
        <SelectField
          field={false}
          label="条件范围"
          value={node.scope}
          selectedDisplay={optionDisplay(ALL_SCOPE_OPTIONS, node.scope)}
          options={context.stage === "all" ? ALL_SCOPE_OPTIONS : SCOPE_OPTIONS}
          onChange={changeScope}
          disabled={context.disabled}
          placeholder="选择条件范围"
          emptyText="暂无条件范围"
        />
      ) : null}
      {node.scope === "conversation" ? (
        <ConversationRuleRow
          rule={node.rule}
          appId={context.appId ?? ""}
          chats={context.chats ?? EMPTY_CHATS}
          disabled={context.disabled === true}
          groupOnly={context.groupOnly === true}
          resolveChats={context.resolveChats ?? resolveNoChats}
          onChange={changeConversation}
        />
      ) : null}
      {node.scope === "user" ? (
        <UserRuleRow
          rule={node.rule}
          appId={context.appId ?? ""}
          users={context.users ?? EMPTY_USERS}
          bots={context.bots}
          disabled={context.disabled === true}
          groupOnly={context.groupOnly === true}
          resolveUsers={context.resolveUsers ?? resolveNoUsers}
          onChange={changeUser}
        />
      ) : null}
      {node.scope === "message" ? (
        <MessageRuleRow
          rule={node.rule}
          index={0}
          rules={[node.rule]}
          disabled={context.disabled === true}
          inputSupported={context.inputSupported !== false}
          onChange={changeMessage}
          showRemove={false}
        />
      ) : null}
    </View>
  );
}

function ChildCondition({
  node,
  parent,
  onChange,
  ...props
}: Omit<Parameters<typeof Condition>[0], "onRemove"> & {
  parent: Extract<LarkRuleTree, { type: "and" | "or" }>;
}) {
  const change = useCallback(
    (next: LarkRuleTree) =>
      onChange({
        ...parent,
        children: parent.children.map((child) => (child.id === node.id ? next : child)),
      }),
    [node.id, onChange, parent],
  );
  const remove = useCallback(
    () =>
      onChange({ ...parent, children: parent.children.filter((child) => child.id !== node.id) }),
    [node.id, onChange, parent],
  );
  return <Condition {...props} node={node} onChange={change} onRemove={remove} />;
}

function Condition({
  node,
  context,
  collapseState,
  depth,
  full,
  onChange,
  onRemove,
}: {
  node: LarkRuleTree;
  context: EditorContext;
  collapseState: CollapseState;
  depth: number;
  full: boolean;
  onChange: (node: LarkRuleTree) => void;
  onRemove: () => void;
}) {
  const [parentDialogOpen, setParentDialogOpen] = useState(false);
  const { collapsedNodes, onToggleCollapsed } = collapseState;
  const collapsed = collapsedNodes[node.id] ?? false;
  const toggleCollapsed = useCallback(
    () => onToggleCollapsed(node.id),
    [onToggleCollapsed, node.id],
  );
  const parentDisabled =
    context.disabled === true || full || depth >= LARK_RULE_TREE_FORM_MAX_DEPTH;
  const openParentDialog = useCallback(() => {
    if (!parentDisabled) setParentDialogOpen(true);
  }, [parentDisabled]);
  const closeParentDialog = useCallback(() => setParentDialogOpen(false), []);
  const addParent = useCallback(
    (type: "or" | "and") => {
      if (node.type !== "leaf" || parentDisabled) return;
      closeParentDialog();
      onChange({ ...createLarkRuleTreeNode(type, node.scope), type, children: [node] });
    },
    [closeParentDialog, node, onChange, parentDisabled],
  );
  const addAndParent = useCallback(() => addParent("and"), [addParent]);
  const addOrParent = useCallback(() => addParent("or"), [addParent]);
  const switchType = useCallback(
    (type: LarkRuleTree["type"]) => {
      if (type === node.type) return;
      if (type !== "leaf" && node.type !== "leaf") onChange({ ...node, type });
      else
        onChange({
          ...createLarkRuleTreeNode(
            type,
            context.stage === "audience" ? "conversation" : "message",
          ),
          id: node.id,
        });
    },
    [context.stage, node, onChange],
  );
  const add = useCallback(
    (child: LarkRuleTree) => {
      if (node.type !== "leaf") onChange({ ...node, children: [...node.children, child] });
    },
    [node, onChange],
  );
  return (
    <View style={styles.condition}>
      <View style={styles.actions}>
        <Button
          size="sm"
          variant="ghost"
          leftIcon={collapsed ? ChevronRight : ChevronDown}
          onPress={toggleCollapsed}
          aria-expanded={!collapsed}
          testID={`lark-rule-toggle-${node.id}`}
        >
          {collapsed ? "展开条件" : "折叠条件"}
        </Button>
        <SelectField
          field={false}
          label="条件类型"
          value={node.type}
          selectedDisplay={optionDisplay(TYPE_OPTIONS, node.type)}
          options={TYPE_OPTIONS}
          onChange={switchType}
          disabled={context.disabled}
          placeholder="选择条件类型"
          emptyText="暂无条件类型"
        />
        {node.type === "leaf" ? (
          <Button size="sm" variant="outline" onPress={openParentDialog} disabled={parentDisabled}>
            添加父节点
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onPress={onRemove} disabled={context.disabled}>
          删除条件
        </Button>
      </View>
      {parentDialogOpen ? (
        <AdaptiveModalSheet
          header={PARENT_DIALOG_HEADER}
          visible={node.type === "leaf" && !parentDisabled}
          onClose={closeParentDialog}
          desktopMaxWidth={420}
          testID="lark-rule-parent-dialog"
        >
          <View style={styles.section}>
            <Text style={settingsStyles.rowHint}>选择新父节点的组合方式</Text>
            <Button variant="outline" onPress={addAndParent} disabled={parentDisabled}>
              且
            </Button>
            <Text style={settingsStyles.rowHint}>所有子条件都需满足</Text>
            <Button variant="outline" onPress={addOrParent} disabled={parentDisabled}>
              或
            </Button>
            <Text style={settingsStyles.rowHint}>任一子条件满足即可</Text>
            <Button variant="ghost" onPress={closeParentDialog}>
              取消
            </Button>
          </View>
        </AdaptiveModalSheet>
      ) : null}
      {collapsed ? (
        <Text
          style={settingsStyles.rowHint}
          numberOfLines={2}
          testID={`lark-rule-summary-${node.id}`}
        >
          {conditionSummary(node, context)}
        </Text>
      ) : null}
      <View
        style={[styles.section, collapsed && styles.hidden]}
        testID={`lark-rule-body-${node.id}`}
      >
        {node.type === "leaf" ? (
          <TreeLeaf node={node} context={context} onChange={onChange} />
        ) : (
          <>
            <Text style={settingsStyles.rowHint}>
              {node.type === "or" ? "任一子条件满足即可" : "所有子条件都需满足"}
            </Text>
            {node.children.map((child) => (
              <ChildCondition
                key={child.id}
                node={child}
                parent={node}
                context={context}
                collapseState={collapseState}
                depth={depth + 1}
                full={full}
                onChange={onChange}
              />
            ))}
            {!node.children.length ? (
              <Text style={settingsStyles.rowHint}>请添加至少一个子条件</Text>
            ) : null}
            <AddCondition
              context={context}
              child
              disabled={context.disabled === true || full || depth >= LARK_RULE_TREE_FORM_MAX_DEPTH}
              onAdd={add}
            />
          </>
        )}
      </View>
    </View>
  );
}

function TreeLeaf(props: {
  node: Extract<LarkRuleTree, { type: "leaf" }>;
  context: EditorContext;
  onChange: (node: LarkRuleTree) => void;
}) {
  if (props.context.renderLeaf)
    return props.context.renderLeaf(props.node, props.onChange, props.context.disabled === true);
  return <LeafFields {...props} />;
}

export function LarkRuleTreeCompatibilityHint({ supported }: { supported: boolean }) {
  if (supported) return null;
  return <Text style={settingsStyles.rowHint}>请更新宿主后再编辑和保存规则树</Text>;
}

export function LarkRuleTreeEditor({
  label,
  hint,
  tree,
  onChange,
  ...context
}: EditorContext & {
  label: string;
  hint: string;
  tree: LarkRuleTree | null;
  onChange: (tree: LarkRuleTree | null) => void;
}) {
  const [collapsedNodes, setCollapsedNodes] = useState<Record<string, boolean>>({});
  const onToggleCollapsed = useCallback((id: string) => {
    setCollapsedNodes((current) => ({ ...current, [id]: !current[id] }));
  }, []);
  const collapseState = useMemo(
    () => ({ collapsedNodes, onToggleCollapsed }),
    [collapsedNodes, onToggleCollapsed],
  );
  const remove = useCallback(() => onChange(null), [onChange]);
  function count(node: LarkRuleTree): number {
    return (
      1 +
      (node.type === "leaf" ? 0 : node.children.reduce((total, child) => total + count(child), 0))
    );
  }
  const full = tree !== null && count(tree) >= LARK_RULE_TREE_FORM_MAX_NODES;
  return (
    <View style={styles.section} accessibilityLabel={label}>
      <Text style={settingsStyles.rowTitle}>{label}</Text>
      <Text style={settingsStyles.rowHint}>{hint}</Text>
      {tree ? (
        <Condition
          key={tree.id}
          node={tree}
          context={context}
          collapseState={collapseState}
          depth={1}
          full={full}
          onChange={onChange}
          onRemove={remove}
        />
      ) : (
        <>
          <Text style={settingsStyles.rowHint}>未配置条件</Text>
          <AddCondition context={context} disabled={context.disabled === true} onAdd={onChange} />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.spacing[2] },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: theme.spacing[2] },
  condition: { gap: theme.spacing[2], paddingLeft: theme.spacing[3] },
  hidden: { display: "none" },
}));
