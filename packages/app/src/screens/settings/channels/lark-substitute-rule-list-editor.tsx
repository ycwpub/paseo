import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  LarkDirectoryChat,
  LarkDirectoryUser,
  LarkSubstituteAudienceConversationRule,
  LarkSubstituteAudienceRuleGroup,
  LarkSubstituteAudienceUserRule,
  LarkSubstituteMessageRule,
  LarkMessageRuleInput,
} from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import {
  SelectField,
  type SelectFieldDisplay,
  type SelectFieldOption,
} from "@/components/ui/select-field";
import { settingsStyles } from "@/styles/settings";
import { LarkChatDirectoryField } from "./lark-directory-fields";
import {
  findLarkDirectoryChat,
  formatLarkUserIdentity,
  getLarkUserDisplayName,
  findLarkRuleBot,
  formatLarkBotIdentity,
  type LarkRuleBot,
} from "./lark-directory-format";
import { LarkUserDirectoryPicker } from "./lark-user-directory-picker";
import {
  createAudienceRuleGroup,
  createConversationRule,
  createMessageRule,
  createUserRule,
  type LarkSubstituteConversationRuleType,
  type LarkSubstituteMessageRuleType,
  type LarkSubstituteUserRuleType,
} from "./lark-substitute-rule-form-model";
import { getLarkSubstituteRuleListOptions } from "./lark-substitute-rule-list-options";
import { LarkMessageRuleInputField } from "./lark-message-rule-input-field";

export function optionDisplay<T extends string>(
  options: readonly SelectFieldOption<T>[],
  value: T,
): SelectFieldDisplay {
  const option = options.find((entry) => entry.value === value);
  return { label: option?.label ?? value, description: option?.description };
}

function replaceRule<T extends { id: string }>(rules: readonly T[], next: T): T[] {
  return rules.map((rule) => (rule.id === next.id ? next : rule));
}

function removeRule<T extends { id: string }>(rules: readonly T[], id: string): T[] {
  return rules.filter((rule) => rule.id !== id);
}

function GroupRuleFields({
  rule,
  appId,
  chats,
  disabled,
  resolveChats,
  onChange,
}: {
  rule: Extract<LarkSubstituteAudienceConversationRule, { type: "group" }>;
  appId: string;
  chats: readonly LarkDirectoryChat[];
  disabled: boolean;
  resolveChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
  onChange: (rule: LarkSubstituteAudienceConversationRule) => void;
}) {
  const handleChatChange = useCallback(
    (chatId: string, resolvedChat?: LarkDirectoryChat) => {
      const chat = resolvedChat ?? findLarkDirectoryChat(chats, appId, chatId);
      onChange({
        ...rule,
        chatId,
        groupId: chat?.groupId ?? null,
        name: chat?.name ?? null,
      });
    },
    [appId, chats, onChange, rule],
  );
  return (
    <LarkChatDirectoryField
      label="群"
      hint="通过群名称或群聊 ID 搜索当前身份可见的群聊"
      appId={appId}
      chatId={rule.chatId}
      selectedName={rule.name}
      hydrateSelected
      chats={chats}
      resolveChats={resolveChats}
      onChange={handleChatChange}
      disabled={disabled}
    />
  );
}

export function ConversationRuleRow({
  rule,
  appId,
  chats,
  disabled,
  groupOnly,
  resolveChats,
  onChange,
  onRemove,
}: {
  rule: LarkSubstituteAudienceConversationRule;
  appId: string;
  chats: readonly LarkDirectoryChat[];
  disabled: boolean;
  groupOnly: boolean;
  resolveChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
  onChange: (rule: LarkSubstituteAudienceConversationRule) => void;
  onRemove?: () => void;
}) {
  const options = getLarkSubstituteRuleListOptions({ groupOnly }).conversation;
  const handleTypeChange = useCallback(
    (type: LarkSubstituteConversationRuleType) => {
      onChange({ ...createConversationRule(type), id: rule.id });
    },
    [onChange, rule.id],
  );
  const handleDescriptionChange = useCallback(
    (description: string) => {
      if (rule.type === "group_ai_category") onChange({ ...rule, description });
    },
    [onChange, rule],
  );
  const handlePatternChange = useCallback(
    (pattern: string) => {
      if (rule.type === "group_name_regex" || rule.type === "group_first_message_regex") {
        onChange({ ...rule, pattern });
      }
    },
    [onChange, rule],
  );
  const handleScriptChange = useCallback(
    (script: string) => {
      if (rule.type === "python") onChange({ ...rule, script });
    },
    [onChange, rule],
  );
  return (
    <View style={styles.ruleRow}>
      <View style={styles.ruleContent}>
        <SelectField
          field={false}
          label="会话范围类型"
          value={rule.type}
          selectedDisplay={optionDisplay(options, rule.type)}
          options={options}
          onChange={handleTypeChange}
          placeholder="选择会话范围"
          emptyText="暂无会话范围类型"
          disabled={disabled}
        />
        {rule.type === "group" ? (
          <GroupRuleFields
            rule={rule}
            appId={appId}
            chats={chats}
            disabled={disabled}
            resolveChats={resolveChats}
            onChange={onChange}
          />
        ) : null}
        {rule.type === "group_ai_category" ? (
          <Field label="群 AI 分类" hint="Agent 会结合群名称和当前问题上下文进行语义分类">
            <FormTextInput
              value={rule.description}
              onChangeText={handleDescriptionChange}
              placeholder="例如：研发协作群、结算告警群"
              multiline
              editable={!disabled}
            />
          </Field>
        ) : null}
        {rule.type === "group_name_regex" ? (
          <Field label="群名称正则表达式">
            <FormTextInput
              value={rule.pattern}
              onChangeText={handlePatternChange}
              placeholder="例如：^研发.*群$"
              editable={!disabled}
            />
          </Field>
        ) : null}
        {rule.type === "group_first_message_regex" ? (
          <Field
            label="群首条消息正则表达式"
            hint="机器人优先、授权用户回退获取群内最早一条消息，用正则匹配其内容"
          >
            <FormTextInput
              value={rule.pattern}
              onChangeText={handlePatternChange}
              placeholder="例如：工单卡片|问题标签"
              editable={!disabled}
            />
          </Field>
        ) : null}
        {rule.type === "python" ? (
          <Field
            label="Python 脚本"
            hint="message 为原始消息字典，message_content 为 content 字典，message_text 为归一化正文；value 为群 chat_id，需给 result 赋布尔值"
          >
            <FormTextInput
              value={rule.script}
              onChangeText={handleScriptChange}
              placeholder="例如：result = value.startswith('oc_')"
              multiline
              editable={!disabled}
            />
          </Field>
        ) : null}
      </View>
      {onRemove ? (
        <Button size="sm" variant="ghost" onPress={onRemove} disabled={disabled}>
          删除
        </Button>
      ) : null}
    </View>
  );
}

function UserDirectoryFields({
  rule,
  appId,
  users,
  disabled,
  resolveUsers,
  onChange,
}: {
  rule: Extract<
    LarkSubstituteAudienceUserRule,
    { type: "user_name" | "user_open_id" | "user_email" }
  >;
  appId: string;
  users: readonly LarkDirectoryUser[];
  disabled: boolean;
  resolveUsers: (appId: string, emails: string[]) => Promise<LarkDirectoryUser[]>;
  onChange: (rule: LarkSubstituteAudienceUserRule) => void;
}) {
  const [lookup, setLookup] = useState("");
  const [resolvedUsers, setResolvedUsers] = useState<LarkDirectoryUser[]>([]);
  const [searchResults, setSearchResults] = useState<LarkDirectoryUser[] | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resolving, setResolving] = useState(false);
  const searchScope = useRef({ appId, resolveUsers });
  if (searchScope.current.appId !== appId || searchScope.current.resolveUsers !== resolveUsers)
    searchScope.current = { appId, resolveUsers };
  useEffect(() => {
    setResolvedUsers([]);
    setSearchResults(null);
    setFeedback(null);
    setError(null);
    setResolving(false);
  }, [appId, resolveUsers]);
  const availableUsers = useMemo(() => {
    const merged = new Map<string, LarkDirectoryUser>();
    for (const user of [...users, ...resolvedUsers]) {
      if (user.appId === appId) merged.set(user.openId, user);
    }
    return [...merged.values()];
  }, [appId, resolvedUsers, users]);
  const selectedOpenId = rule.openId;
  const selectedUser = availableUsers.find((user) => user.openId === selectedOpenId);
  const selectedName =
    getLarkUserDisplayName(selectedUser ?? {}) ??
    getLarkUserDisplayName({ displayName: rule.name, openId: selectedOpenId });
  const selectedDisplay = useMemo<SelectFieldDisplay | null>(() => {
    return selectedOpenId
      ? {
          label: formatLarkUserIdentity({
            displayName: selectedName,
            email: selectedUser?.email || rule.email,
            openId: selectedOpenId,
          }),
        }
      : null;
  }, [rule.email, selectedName, selectedUser, selectedOpenId]);
  const selectionScope = searchScope.current;
  useEffect(() => {
    if (disabled || !appId || !selectedOpenId || selectedName) return;
    let active = true;
    async function hydrate(openId: string) {
      try {
        const resolved = await resolveUsers(appId, [openId]);
        if (!active || searchScope.current !== selectionScope) return;
        const matching = resolved.filter((user) => user.appId === appId && user.openId === openId);
        setResolvedUsers((current) => [...current, ...matching]);
      } catch (lookupError) {
        if (active && searchScope.current === selectionScope)
          setError(lookupError instanceof Error ? lookupError.message : String(lookupError));
      }
    }
    void hydrate(selectedOpenId);
    return () => {
      active = false;
    };
  }, [appId, selectionScope, disabled, resolveUsers, selectedName, selectedOpenId]);
  const selectUser = useCallback(
    (user: LarkDirectoryUser) => {
      setFeedback(`已选择用户：${formatLarkUserIdentity(user)}`);
      if (rule.type === "user_name") {
        setError(null);
        onChange({
          ...rule,
          name: user.displayName || user.openId,
          openId: user.openId,
          email: user.email,
        });
        return;
      }
      setError(null);
      if (rule.type === "user_open_id") {
        onChange({
          ...rule,
          openId: user.openId,
          name: user.displayName,
          email: user.email,
        });
      } else if (user.email) {
        onChange({
          ...rule,
          email: user.email,
          openId: user.openId,
          name: user.displayName,
        });
      } else {
        setFeedback(null);
        setError("旧版邮箱规则需要联系人邮箱，请切换为“用户 open_id”");
      }
    },
    [onChange, rule],
  );
  const resolveUser = useCallback(async () => {
    if (disabled || resolving || !appId) return;
    const query = lookup.trim();
    setFeedback(null);
    setError(null);
    if (!query) {
      setError("请输入用户名称、邮箱或用户 ID");
      return;
    }
    const normalized = query.toLocaleLowerCase();
    const localMatches = availableUsers.filter((user) =>
      [user.displayName, user.email, user.openId].some((value) =>
        value?.toLocaleLowerCase().includes(normalized),
      ),
    );
    if (localMatches.length > 0) {
      setSearchResults(localMatches);
      if (localMatches.length === 1) selectUser(localMatches[0]!);
      else setFeedback("找到多个用户，请从下方结果中选择");
      return;
    }
    setResolving(true);
    setSearchResults([]);
    setFeedback("正在搜索飞书联系人…");
    const currentScope = searchScope.current;
    try {
      const resolved = await resolveUsers(appId, [query]);
      if (searchScope.current !== currentScope) return;
      setSearchResults(resolved);
      setResolvedUsers((current) => [...current, ...resolved]);
      if (resolved.length === 1 && resolved[0]) {
        selectUser(resolved[0]);
      } else if (resolved.length > 1) {
        setFeedback("找到多个用户，请从下方结果中选择");
      } else {
        setFeedback(`飞书未找到用户：${query}`);
      }
    } catch (lookupError) {
      if (searchScope.current !== currentScope) return;
      setFeedback(null);
      setError(lookupError instanceof Error ? lookupError.message : String(lookupError));
    } finally {
      if (searchScope.current === currentScope) setResolving(false);
    }
  }, [appId, availableUsers, disabled, lookup, resolveUsers, resolving, selectUser]);
  const changeIdentity = useCallback(
    (value: string) => {
      if (rule.type === "user_name") {
        onChange({ ...rule, name: value, openId: null, email: null });
      } else if (rule.type === "user_open_id") {
        onChange({ ...rule, openId: value, name: null, email: null });
      } else {
        onChange({ ...rule, email: value, openId: null, name: null });
      }
    },
    [onChange, rule],
  );
  const identityField = getUserIdentityField(rule);

  return (
    <View style={styles.ruleFields}>
      <Field label={identityField.label}>
        <FormTextInput
          value={identityField.value}
          onChangeText={changeIdentity}
          placeholder={identityField.placeholder}
          editable={!disabled}
        />
      </Field>
      <View style={styles.lookupRow}>
        <FormTextInput
          value={lookup}
          onChangeText={setLookup}
          placeholder="输入用户名、邮箱或用户 ID，从飞书搜索"
          editable={!disabled && !resolving}
          style={styles.lookupInput}
          onSubmitEditing={resolveUser}
        />
        <Button
          size="sm"
          variant="outline"
          onPress={resolveUser}
          loading={resolving}
          disabled={disabled || resolving || !appId}
        >
          从飞书搜索
        </Button>
      </View>
      {feedback ? (
        <Text role="status" accessibilityLiveRegion="polite" style={settingsStyles.rowHint}>
          {feedback}
        </Text>
      ) : null}
      <LarkUserDirectoryPicker
        appId={appId}
        users={searchResults ?? availableUsers}
        selectedOpenId={selectedOpenId}
        selectedDisplay={selectedDisplay}
        onSelect={selectUser}
        label="从通讯录选择用户"
        placeholder="搜索通讯录中的用户名、邮箱或用户 ID"
        disabled={disabled}
        field={false}
      />
      {selectedDisplay ? (
        <Text style={settingsStyles.rowHint} selectable>
          {selectedDisplay.label}
        </Text>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" style={settingsStyles.rowError}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

function getUserIdentityField(
  rule: Extract<
    LarkSubstituteAudienceUserRule,
    { type: "user_name" | "user_open_id" | "user_email" }
  >,
): { label: string; value: string; placeholder: string } {
  if (rule.type === "user_name") {
    return { label: "用户名称", value: rule.name, placeholder: "输入用户名称" };
  }
  if (rule.type === "user_open_id") {
    return {
      label: "用户 open_id",
      value: rule.openId,
      placeholder: "输入 ou_xxx，或在下方搜索",
    };
  }
  return { label: "用户邮箱（旧配置）", value: rule.email, placeholder: "输入用户邮箱" };
}

export function UserRuleRow({
  rule,
  appId,
  users,
  bots = [],
  disabled,
  groupOnly,
  resolveUsers,
  onChange,
  onRemove,
}: {
  rule: LarkSubstituteAudienceUserRule;
  appId: string;
  users: readonly LarkDirectoryUser[];
  bots?: readonly LarkRuleBot[];
  disabled: boolean;
  groupOnly: boolean;
  resolveUsers: (appId: string, emails: string[]) => Promise<LarkDirectoryUser[]>;
  onChange: (rule: LarkSubstituteAudienceUserRule) => void;
  onRemove?: () => void;
}) {
  const options = getLarkSubstituteRuleListOptions({ groupOnly }).user;
  const selectedBot =
    rule.type === "bot_app_id" || rule.type === "bot_name" ? findLarkRuleBot(bots, rule) : null;
  const handleTypeChange = useCallback(
    (type: LarkSubstituteUserRuleType) => {
      onChange({ ...createUserRule(type), id: rule.id });
    },
    [onChange, rule.id],
  );
  const handleBotAppIdChange = useCallback(
    (nextAppId: string) => {
      if (rule.type === "bot_app_id") onChange({ ...rule, appId: nextAppId });
    },
    [onChange, rule],
  );
  const handleBotNameChange = useCallback(
    (name: string) => {
      if (rule.type === "bot_name") onChange({ ...rule, name });
    },
    [onChange, rule],
  );
  const handleScriptChange = useCallback(
    (script: string) => {
      if (rule.type === "python") onChange({ ...rule, script });
    },
    [onChange, rule],
  );
  return (
    <View style={styles.ruleRow}>
      <View style={styles.ruleContent}>
        <SelectField
          field={false}
          label="用户/机器人范围类型"
          value={rule.type}
          selectedDisplay={optionDisplay(options, rule.type)}
          options={options}
          onChange={handleTypeChange}
          placeholder="选择用户或机器人范围"
          emptyText="暂无用户或机器人范围类型"
          disabled={disabled}
        />
        {rule.type === "user_name" || rule.type === "user_open_id" || rule.type === "user_email" ? (
          <UserDirectoryFields
            rule={rule}
            appId={appId}
            users={users}
            disabled={disabled}
            resolveUsers={resolveUsers}
            onChange={onChange}
          />
        ) : null}
        {rule.type === "bot_app_id" ? (
          <Field label="机器人 app_id" hint="输入飞书机器人的 app_id">
            <FormTextInput
              value={rule.appId}
              onChangeText={handleBotAppIdChange}
              placeholder="例如：cli_xxx"
              editable={!disabled}
            />
          </Field>
        ) : null}
        {rule.type === "bot_name" ? (
          <Field label="机器人名称" hint="按飞书消息中显示的机器人名称精确匹配">
            <FormTextInput
              value={rule.name}
              onChangeText={handleBotNameChange}
              placeholder="例如：袁昌旺的 paseo_mac"
              editable={!disabled}
            />
          </Field>
        ) : null}
        {selectedBot ? (
          <Text style={settingsStyles.rowHint} selectable>
            {formatLarkBotIdentity(selectedBot)}
          </Text>
        ) : null}
        {rule.type === "python" ? (
          <Field
            label="Python 脚本"
            hint="message 为原始消息字典，message_content 为 content 字典，message_text 为归一化正文；value 为发送人 open_id，需给 result 赋布尔值"
          >
            <FormTextInput
              value={rule.script}
              onChangeText={handleScriptChange}
              placeholder="例如：result = value.startswith('ou_')"
              multiline
              editable={!disabled}
            />
          </Field>
        ) : null}
      </View>
      {onRemove ? (
        <Button size="sm" variant="ghost" onPress={onRemove} disabled={disabled}>
          删除
        </Button>
      ) : null}
    </View>
  );
}

function AudienceRuleGroupCard({
  group,
  index,
  appId,
  users,
  chats,
  disabled,
  groupOnly,
  resolveUsers,
  resolveChats,
  onChange,
  onRemove,
}: {
  group: LarkSubstituteAudienceRuleGroup;
  index: number;
  appId: string;
  users: readonly LarkDirectoryUser[];
  chats: readonly LarkDirectoryChat[];
  disabled: boolean;
  groupOnly: boolean;
  resolveUsers: (appId: string, emails: string[]) => Promise<LarkDirectoryUser[]>;
  resolveChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
  onChange: (group: LarkSubstituteAudienceRuleGroup) => void;
  onRemove: () => void;
}) {
  const addConversationRule = useCallback(
    () =>
      onChange({
        ...group,
        conversationRules: [...group.conversationRules, createConversationRule()],
      }),
    [group, onChange],
  );
  const addUserRule = useCallback(
    () => onChange({ ...group, userRules: [...group.userRules, createUserRule()] }),
    [group, onChange],
  );
  return (
    <View style={styles.groupCard}>
      <View style={styles.groupHeader}>
        <Text style={settingsStyles.rowTitle}>名单 {index + 1}</Text>
        <Button size="sm" variant="ghost" onPress={onRemove} disabled={disabled}>
          删除名单
        </Button>
      </View>
      <View style={styles.layer}>
        <View style={styles.layerHeader}>
          <View style={styles.headingText}>
            <Text style={settingsStyles.rowTitle}>第一层：会话范围</Text>
            <Text style={settingsStyles.rowHint}>本层多条规则之间为“或”</Text>
          </View>
          <Button size="sm" variant="outline" onPress={addConversationRule} disabled={disabled}>
            添加会话范围
          </Button>
        </View>
        {group.conversationRules.map((rule) => (
          <ConversationRuleListItem
            key={rule.id}
            group={group}
            rule={rule}
            appId={appId}
            chats={chats}
            disabled={disabled}
            groupOnly={groupOnly}
            resolveChats={resolveChats}
            onChange={onChange}
          />
        ))}
      </View>
      <View style={styles.andDivider}>
        <Text style={styles.andText}>且</Text>
      </View>
      <View style={styles.layer}>
        <View style={styles.layerHeader}>
          <View style={styles.headingText}>
            <Text style={settingsStyles.rowTitle}>第二层：用户/机器人范围</Text>
            <Text style={settingsStyles.rowHint}>本层多条规则之间为“或”</Text>
          </View>
          <Button size="sm" variant="outline" onPress={addUserRule} disabled={disabled}>
            添加用户/机器人范围
          </Button>
        </View>
        {group.userRules.map((rule) => (
          <UserRuleListItem
            key={rule.id}
            group={group}
            rule={rule}
            appId={appId}
            users={users}
            disabled={disabled}
            groupOnly={groupOnly}
            resolveUsers={resolveUsers}
            onChange={onChange}
          />
        ))}
      </View>
    </View>
  );
}

function ConversationRuleListItem({
  group,
  rule,
  appId,
  chats,
  disabled,
  groupOnly,
  resolveChats,
  onChange,
}: {
  group: LarkSubstituteAudienceRuleGroup;
  rule: LarkSubstituteAudienceConversationRule;
  appId: string;
  chats: readonly LarkDirectoryChat[];
  disabled: boolean;
  groupOnly: boolean;
  resolveChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
  onChange: (group: LarkSubstituteAudienceRuleGroup) => void;
}) {
  const changeRule = useCallback(
    (next: LarkSubstituteAudienceConversationRule) =>
      onChange({
        ...group,
        conversationRules: replaceRule(group.conversationRules, next),
      }),
    [group, onChange],
  );
  const removeCurrentRule = useCallback(
    () =>
      onChange({
        ...group,
        conversationRules: removeRule(group.conversationRules, rule.id),
      }),
    [group, onChange, rule.id],
  );
  return (
    <ConversationRuleRow
      rule={rule}
      appId={appId}
      chats={chats}
      disabled={disabled}
      groupOnly={groupOnly}
      resolveChats={resolveChats}
      onChange={changeRule}
      onRemove={removeCurrentRule}
    />
  );
}

function UserRuleListItem({
  group,
  rule,
  appId,
  users,
  disabled,
  groupOnly,
  resolveUsers,
  onChange,
}: {
  group: LarkSubstituteAudienceRuleGroup;
  rule: LarkSubstituteAudienceUserRule;
  appId: string;
  users: readonly LarkDirectoryUser[];
  disabled: boolean;
  groupOnly: boolean;
  resolveUsers: (appId: string, emails: string[]) => Promise<LarkDirectoryUser[]>;
  onChange: (group: LarkSubstituteAudienceRuleGroup) => void;
}) {
  const changeRule = useCallback(
    (next: LarkSubstituteAudienceUserRule) =>
      onChange({ ...group, userRules: replaceRule(group.userRules, next) }),
    [group, onChange],
  );
  const removeCurrentRule = useCallback(
    () => onChange({ ...group, userRules: removeRule(group.userRules, rule.id) }),
    [group, onChange, rule.id],
  );
  return (
    <UserRuleRow
      rule={rule}
      appId={appId}
      users={users}
      disabled={disabled}
      groupOnly={groupOnly}
      resolveUsers={resolveUsers}
      onChange={changeRule}
      onRemove={removeCurrentRule}
    />
  );
}

function AudienceRuleGroupListItem({
  group,
  index,
  ruleGroups,
  appId,
  users,
  chats,
  disabled,
  groupOnly,
  resolveUsers,
  resolveChats,
  onChange,
}: {
  group: LarkSubstituteAudienceRuleGroup;
  index: number;
  ruleGroups: LarkSubstituteAudienceRuleGroup[];
  appId: string;
  users: readonly LarkDirectoryUser[];
  chats: readonly LarkDirectoryChat[];
  disabled: boolean;
  groupOnly: boolean;
  resolveUsers: (appId: string, emails: string[]) => Promise<LarkDirectoryUser[]>;
  resolveChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
  onChange: (groups: LarkSubstituteAudienceRuleGroup[]) => void;
}) {
  const changeGroup = useCallback(
    (next: LarkSubstituteAudienceRuleGroup) => onChange(replaceRule(ruleGroups, next)),
    [onChange, ruleGroups],
  );
  const removeGroup = useCallback(
    () => onChange(removeRule(ruleGroups, group.id)),
    [group.id, onChange, ruleGroups],
  );
  return (
    <AudienceRuleGroupCard
      group={group}
      index={index}
      appId={appId}
      users={users}
      chats={chats}
      disabled={disabled}
      groupOnly={groupOnly}
      resolveUsers={resolveUsers}
      resolveChats={resolveChats}
      onChange={changeGroup}
      onRemove={removeGroup}
    />
  );
}

export function LarkSubstituteAudienceRuleListEditor({
  label,
  hint,
  ruleGroups,
  appId,
  users,
  chats,
  resolveUsers,
  resolveChats,
  disabled = false,
  groupOnly = false,
  onChange,
}: {
  label: string;
  hint: string;
  ruleGroups: LarkSubstituteAudienceRuleGroup[];
  appId: string;
  users: readonly LarkDirectoryUser[];
  chats: readonly LarkDirectoryChat[];
  resolveUsers: (appId: string, emails: string[]) => Promise<LarkDirectoryUser[]>;
  resolveChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
  disabled?: boolean;
  groupOnly?: boolean;
  onChange: (groups: LarkSubstituteAudienceRuleGroup[]) => void;
}) {
  const addGroup = useCallback(
    () => onChange([...ruleGroups, createAudienceRuleGroup()]),
    [onChange, ruleGroups],
  );
  return (
    <View style={styles.listSection}>
      <View style={styles.listHeading}>
        <View style={styles.headingText}>
          <Text style={settingsStyles.rowTitle}>{label}</Text>
          <Text style={settingsStyles.rowHint}>{hint}</Text>
        </View>
        <Button size="sm" variant="outline" onPress={addGroup} disabled={disabled}>
          添加名单
        </Button>
      </View>
      {ruleGroups.length === 0 ? (
        <Text style={settingsStyles.rowHint}>未配置名单。</Text>
      ) : (
        ruleGroups.map((group, index) => (
          <AudienceRuleGroupListItem
            key={group.id}
            group={group}
            index={index}
            ruleGroups={ruleGroups}
            appId={appId}
            users={users}
            chats={chats}
            disabled={disabled}
            groupOnly={groupOnly}
            resolveUsers={resolveUsers}
            resolveChats={resolveChats}
            onChange={onChange}
          />
        ))
      )}
    </View>
  );
}

function isValueMessageRule(
  rule: LarkSubstituteMessageRule,
): rule is Extract<LarkSubstituteMessageRule, { value: string }> {
  return (
    rule.type === "equals" ||
    rule.type === "contains" ||
    rule.type === "not_contains" ||
    rule.type === "starts_with" ||
    rule.type === "ends_with"
  );
}

export function MessageRuleRow({
  rule,
  index,
  rules,
  disabled,
  inputSupported,
  onChange,
  showRemove = true,
}: {
  rule: LarkSubstituteMessageRule;
  index: number;
  rules: LarkSubstituteMessageRule[];
  disabled: boolean;
  inputSupported: boolean;
  onChange: (rules: LarkSubstituteMessageRule[]) => void;
  showRemove?: boolean;
}) {
  const options = getLarkSubstituteRuleListOptions().message;
  const handleTypeChange = useCallback(
    (type: LarkSubstituteMessageRuleType) => {
      const next = { ...createMessageRule(type), id: rule.id };
      if (next.type !== "ai" && rule.type !== "ai" && rule.input) next.input = rule.input;
      onChange(replaceRule(rules, next));
    },
    [onChange, rule, rules],
  );
  const handleInputChange = useCallback(
    (input: LarkMessageRuleInput) => {
      if (rule.type !== "ai") onChange(replaceRule(rules, { ...rule, input }));
    },
    [onChange, rule, rules],
  );
  const handleDescriptionChange = useCallback(
    (description: string) => {
      if (rule.type === "ai") onChange(replaceRule(rules, { ...rule, description }));
    },
    [onChange, rule, rules],
  );
  const handlePatternChange = useCallback(
    (pattern: string) => {
      if (rule.type === "regex") onChange(replaceRule(rules, { ...rule, pattern }));
    },
    [onChange, rule, rules],
  );
  const handleScriptChange = useCallback(
    (script: string) => {
      if (rule.type === "python") onChange(replaceRule(rules, { ...rule, script }));
    },
    [onChange, rule, rules],
  );
  const handleValueChange = useCallback(
    (value: string) => {
      if (isValueMessageRule(rule)) onChange(replaceRule(rules, { ...rule, value }));
    },
    [onChange, rule, rules],
  );
  const handleRemove = useCallback(
    () => onChange(removeRule(rules, rule.id)),
    [onChange, rule.id, rules],
  );
  const rulePromptAssist = useMemo<
    import("@/plugins/text-assist").HostTextAssistOptions | undefined
  >(
    () => ({
      mode: "prompt_optimize",
      label: `AI 匹配描述 ${index + 1}`,
      resetKey: rule.id,
      context: { purpose: "Lark message admission rule" },
    }),
    [index, rule],
  );
  const ruleRegexAssist = useMemo<
    import("@/plugins/text-assist").HostTextAssistOptions | undefined
  >(
    () => ({
      mode: "regex_generate",
      label: `正则表达式 ${index + 1}`,
      resetKey: rule.id,
      context: {
        purpose: "Lark message regex trigger",
        extra: JSON.stringify(
          ("input" in rule ? rule.input : undefined) ?? { type: "message_text" },
        ),
      },
    }),
    [index, rule],
  );
  return (
    <View style={styles.questionRow}>
      <View style={styles.questionInput}>
        <SelectField
          field={false}
          label="匹配方式"
          value={rule.type}
          selectedDisplay={optionDisplay(options, rule.type)}
          options={options}
          onChange={handleTypeChange}
          placeholder="选择匹配方式"
          emptyText="暂无匹配方式"
          disabled={disabled}
        />
        {rule.type !== "ai" && inputSupported ? (
          <LarkMessageRuleInputField
            input={rule.input}
            disabled={disabled}
            onChange={handleInputChange}
          />
        ) : null}
        {rule.type === "ai" ? (
          <FormTextInput
            value={rule.description}
            textAssist={rulePromptAssist}
            onChangeText={handleDescriptionChange}
            placeholder={`AI 描述 ${index + 1}，例如：研发和代码问题`}
            multiline
            editable={!disabled}
          />
        ) : null}
        {rule.type === "regex" ? (
          <Field label="正则表达式">
            <FormTextInput
              value={rule.pattern}
              textAssist={ruleRegexAssist}
              onChangeText={handlePatternChange}
              placeholder="例如：^研发.*问题$"
              editable={!disabled}
            />
          </Field>
        ) : null}
        {rule.type === "python" ? (
          <Field
            label="Python 脚本"
            hint="message 为原始消息字典，message_content 为 content 字典，message_text 为归一化正文；value 为取值方式选定的字符串，需给 result 赋布尔值"
          >
            <FormTextInput
              value={rule.script}
              onChangeText={handleScriptChange}
              placeholder="例如：result = '结算' in value"
              multiline
              editable={!disabled}
            />
          </Field>
        ) : null}
        {isValueMessageRule(rule) ? (
          <Field label="匹配内容">
            <FormTextInput
              value={rule.value}
              onChangeText={handleValueChange}
              placeholder="输入要匹配的文本"
              editable={!disabled}
            />
          </Field>
        ) : null}
      </View>
      {showRemove ? (
        <Button size="sm" variant="ghost" onPress={handleRemove} disabled={disabled}>
          删除
        </Button>
      ) : null}
    </View>
  );
}

export function LarkSubstituteMessageRuleListEditor({
  label,
  hint,
  rules,
  disabled = false,
  inputSupported = true,
  onChange,
}: {
  label: string;
  hint: string;
  rules: LarkSubstituteMessageRule[];
  disabled?: boolean;
  inputSupported?: boolean;
  onChange: (rules: LarkSubstituteMessageRule[]) => void;
}) {
  const addRule = useCallback(() => onChange([...rules, createMessageRule()]), [onChange, rules]);
  return (
    <View style={styles.listSection}>
      <View style={styles.listHeading}>
        <View style={styles.headingText}>
          <Text style={settingsStyles.rowTitle}>{label}</Text>
          <Text style={settingsStyles.rowHint}>{hint}</Text>
        </View>
        <Button size="sm" variant="outline" onPress={addRule} disabled={disabled}>
          添加规则
        </Button>
      </View>
      {!inputSupported ? (
        <Text style={settingsStyles.rowHint}>更新 Paseo daemon 后可从原始消息字段取值。</Text>
      ) : null}
      {rules.length === 0 ? (
        <Text style={settingsStyles.rowHint}>未配置规则。</Text>
      ) : (
        rules.map((rule, index) => (
          <MessageRuleRow
            key={rule.id}
            rule={rule}
            index={index}
            rules={rules}
            disabled={disabled}
            inputSupported={inputSupported}
            onChange={onChange}
          />
        ))
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  listSection: {
    gap: theme.spacing[2],
  },
  listHeading: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: theme.spacing[3],
    justifyContent: "space-between",
  },
  headingText: {
    flex: 1,
    gap: theme.spacing[1],
    minWidth: 0,
  },
  groupCard: {
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    gap: theme.spacing[3],
    padding: theme.spacing[3],
  },
  groupHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: theme.spacing[2],
    justifyContent: "space-between",
  },
  layer: {
    gap: theme.spacing[2],
  },
  layerHeader: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: theme.spacing[2],
    justifyContent: "space-between",
  },
  ruleRow: {
    alignItems: "flex-start",
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    flexDirection: "row",
    gap: theme.spacing[2],
    padding: theme.spacing[2],
  },
  ruleContent: {
    flex: 1,
    gap: theme.spacing[2],
    minWidth: 0,
  },
  ruleFields: {
    gap: theme.spacing[2],
  },
  lookupRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: theme.spacing[2],
    minWidth: 0,
  },
  lookupInput: {
    flex: 1,
    minWidth: 0,
  },
  andDivider: {
    alignItems: "center",
  },
  andText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  questionRow: {
    alignItems: "flex-start",
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    flexDirection: "row",
    gap: theme.spacing[2],
    padding: theme.spacing[3],
  },
  questionInput: {
    flex: 1,
    minWidth: 0,
  },
}));
