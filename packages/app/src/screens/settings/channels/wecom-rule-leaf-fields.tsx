import { useCallback } from "react";
import { View } from "react-native";
import type { LarkRuleTree } from "@getpaseo/protocol/messages";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { createLarkRuleTreeNode } from "./lark-rule-tree-form-model";
import { getLarkSubstituteRuleListOptions } from "./lark-substitute-rule-list-options";
import {
  createConversationRule,
  createUserRule,
  createMessageRule,
  type LarkSubstituteConversationRuleType,
  type LarkSubstituteUserRuleType,
  type LarkSubstituteMessageRuleType,
} from "./lark-substitute-rule-form-model";

type Leaf = Extract<LarkRuleTree, { type: "leaf" }>;
const scopes: SelectFieldOption<Leaf["scope"]>[] = [
  { id: "message", value: "message", label: "消息" },
  { id: "conversation", value: "conversation", label: "会话" },
  { id: "user", value: "user", label: "用户" },
];
const supported = {
  conversation: ["group", "private", "all_groups", "all", "python"],
  user: ["user_open_id", "all_users", "all", "python"],
  message: ["python", "regex", "equals", "contains", "not_contains", "starts_with", "ends_with"],
};

export function WecomRuleLeafFields({
  node,
  onChange,
  disabled,
}: {
  node: Leaf;
  onChange: (node: LarkRuleTree) => void;
  disabled: boolean;
}) {
  const allOptions = getLarkSubstituteRuleListOptions();
  const options = allOptions[node.scope]
    .filter((option) => supported[node.scope].includes(option.value))
    .map((option) => ({
      id: option.id,
      value: option.value,
      label: option.value === "user_open_id" ? "用户 ID" : option.label,
    }));
  const scope = useCallback(
    (value: Leaf["scope"]) =>
      onChange({
        ...createLarkRuleTreeNode("leaf", value),
        id: node.id,
      }),
    [node.id, onChange],
  );
  const type = useCallback(
    (value: string) => {
      if (node.scope === "conversation")
        onChange({
          ...node,
          rule: {
            ...createConversationRule(value as LarkSubstituteConversationRuleType),
            id: node.rule.id,
          },
        });
      else if (node.scope === "user")
        onChange({
          ...node,
          rule: { ...createUserRule(value as LarkSubstituteUserRuleType), id: node.rule.id },
        });
      else
        onChange({
          ...node,
          rule: { ...createMessageRule(value as LarkSubstituteMessageRuleType), id: node.rule.id },
        });
    },
    [node, onChange],
  );
  const text = useCallback(
    (value: string) => {
      const rule = node.rule;
      if (rule.type === "python") onChange({ ...node, rule: { ...rule, script: value } });
      else if (node.scope === "conversation" && node.rule.type === "group")
        onChange({ ...node, rule: { ...node.rule, chatId: value } });
      else if (node.scope === "user" && node.rule.type === "user_open_id")
        onChange({ ...node, rule: { ...node.rule, openId: value } });
      else if (node.scope === "message" && node.rule.type === "regex")
        onChange({ ...node, rule: { ...node.rule, pattern: value } });
      else if (node.scope === "message" && "value" in node.rule)
        onChange({ ...node, rule: { ...node.rule, value } });
    },
    [node, onChange],
  );
  const field = leafText(node);
  return (
    <View>
      <SelectField
        label="条件范围"
        value={node.scope}
        selectedDisplay={scopes.find((option) => option.value === node.scope) ?? null}
        options={scopes}
        onChange={scope}
        disabled={disabled}
        placeholder="选择范围"
        emptyText="暂无范围"
      />
      <SelectField
        label="条件类型"
        value={node.rule.type}
        selectedDisplay={options.find((option) => option.value === node.rule.type) ?? null}
        options={options}
        onChange={type}
        disabled={disabled}
        placeholder="选择条件"
        emptyText="暂无条件"
      />
      {field ? (
        <Field label={field.label} hint={field.hint}>
          <FormTextInput
            key={`${node.id}:${node.rule.id}:${node.scope}:${node.rule.type}`}
            initialValue={field.value}
            onChangeText={text}
            accessibilityLabel={field.label}
            multiline={node.rule.type === "python"}
            editable={!disabled}
          />
        </Field>
      ) : null}
    </View>
  );
}
function leafText(node: Leaf) {
  const rule = node.rule;
  if (rule.type === "python")
    return {
      label: "Python 脚本",
      value: rule.script,
      hint: "使用 result = True / False 返回结果；input 为所选范围的消息正文、会话 ID 或用户 ID。",
    };
  if (rule.type === "group")
    return { label: "群 ID", value: rule.chatId, hint: "填写企业微信回调中的完整群 ID" };
  if (rule.type === "user_open_id")
    return { label: "用户 ID", value: rule.openId, hint: "填写企业微信用户 ID" };
  if (rule.type === "regex")
    return { label: "正则表达式", value: rule.pattern, hint: "匹配消息正文" };
  if ("value" in rule) return { label: "匹配内容", value: rule.value, hint: "匹配消息正文" };
  return null;
}
export function renderWecomRuleLeaf(
  node: Leaf,
  onChange: (node: LarkRuleTree) => void,
  disabled: boolean,
) {
  return <WecomRuleLeafFields node={node} onChange={onChange} disabled={disabled} />;
}
