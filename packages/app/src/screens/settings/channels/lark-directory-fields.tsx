import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { LarkDirectoryChat, LarkDirectoryUser } from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import {
  SelectField,
  type SelectFieldDisplay,
  type SelectFieldOption,
} from "@/components/ui/select-field";
import { settingsStyles } from "@/styles/settings";
import {
  findLarkDirectoryChat,
  formatLarkChatLabel,
  formatLarkChatId,
  formatLarkUserOpenId,
} from "./lark-directory-format";
import { LarkUserDirectoryPicker } from "./lark-user-directory-picker";

function splitEmails(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(/[\s,，;；]+/u)
        .map((entry) => entry.trim().toLocaleLowerCase())
        .filter(Boolean),
    ),
  );
}

interface LarkUserDirectoryFieldProps {
  label: string;
  hint?: string;
  appId: string;
  openIds: string[];
  users: readonly LarkDirectoryUser[];
  multiple?: boolean;
  localOnly?: boolean;
  disabled?: boolean;
  testID?: string;
  onChange: (openIds: string[]) => void;
  resolveUsers: (appId: string, emails: string[]) => Promise<LarkDirectoryUser[]>;
  renderErrorAction?: (message: string, clearError: () => void) => ReactNode;
}

function LarkUserSelectionRow({
  openId,
  label,
  disabled,
  onRemove,
}: {
  openId: string;
  label: string;
  disabled: boolean;
  onRemove: (openId: string) => void;
}) {
  const handleRemove = useCallback(() => onRemove(openId), [onRemove, openId]);
  return (
    <View style={styles.selectionRow}>
      <Text style={styles.selectionText} selectable>
        {label}
      </Text>
      <Button size="sm" variant="ghost" onPress={handleRemove} disabled={disabled}>
        移除
      </Button>
    </View>
  );
}

export function LarkUserDirectoryField({
  label,
  hint,
  appId,
  openIds,
  users,
  multiple = false,
  localOnly = false,
  disabled = false,
  testID,
  onChange,
  resolveUsers,
  renderErrorAction,
}: LarkUserDirectoryFieldProps) {
  const [emailInput, setEmailInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [resolving, setResolving] = useState(false);
  const [resolvedUsers, setResolvedUsers] = useState<LarkDirectoryUser[]>([]);
  const availableUsers = useMemo(() => {
    const merged = new Map<string, LarkDirectoryUser>();
    for (const user of [...users, ...resolvedUsers]) {
      if (user.appId !== appId) continue;
      merged.set(`${user.appId}:${user.openId}`, user);
    }
    return [...merged.values()];
  }, [appId, resolvedUsers, users]);

  const handleResolve = useCallback(async () => {
    const emails = splitEmails(emailInput);
    if (!appId.trim()) {
      setError("请先填写并保存飞书机器人的 App ID 和 App Secret");
      return;
    }
    if (emails.length === 0) {
      setError("请输入用户邮箱");
      return;
    }
    if (!multiple && emails.length > 1) {
      setError("这里只能选择一个用户");
      return;
    }
    setResolving(true);
    setError(null);
    try {
      const resolved = await resolveUsers(appId.trim(), emails);
      setResolvedUsers((current) => {
        const merged = new Map<string, LarkDirectoryUser>();
        for (const user of [...current, ...resolved]) {
          merged.set(`${user.appId}:${user.openId}`, user);
        }
        return [...merged.values()];
      });
      const nextOpenIds = multiple
        ? Array.from(new Set([...openIds, ...resolved.map((user) => user.openId)]))
        : resolved.slice(0, 1).map((user) => user.openId);
      onChange(nextOpenIds);
      setEmailInput("");
    } catch (resolveError) {
      setError(resolveError instanceof Error ? resolveError.message : String(resolveError));
    } finally {
      setResolving(false);
    }
  }, [appId, emailInput, multiple, onChange, openIds, resolveUsers]);

  const removeOpenId = useCallback(
    (openId: string) => {
      onChange(openIds.filter((value) => value !== openId));
    },
    [onChange, openIds],
  );
  const handleDirectorySelect = useCallback(
    (user: LarkDirectoryUser) => {
      const nextOpenIds = multiple ? Array.from(new Set([...openIds, user.openId])) : [user.openId];
      onChange(nextOpenIds);
    },
    [multiple, onChange, openIds],
  );

  return (
    <Field label={label} hint={hint} testID={testID}>
      <LarkUserDirectoryPicker
        appId={appId}
        users={availableUsers}
        excludedOpenIds={multiple ? openIds : []}
        selectedOpenId={multiple ? null : (openIds[0] ?? null)}
        onSelect={handleDirectorySelect}
        disabled={disabled}
        field={false}
      />
      {localOnly ? null : (
        <View style={styles.lookupRow}>
          <FormTextInput
            value={emailInput}
            onChangeText={setEmailInput}
            placeholder={multiple ? "user1@example.com, user2@example.com" : "user@example.com"}
            editable={!disabled && !resolving}
            style={styles.lookupInput}
            onSubmitEditing={handleResolve}
          />
          <Button
            size="sm"
            variant="outline"
            onPress={handleResolve}
            loading={resolving}
            disabled={disabled || resolving}
          >
            通过邮箱查询
          </Button>
        </View>
      )}
      {openIds.length > 0 ? (
        <View style={styles.selectionList}>
          {openIds.map((openId) => (
            <LarkUserSelectionRow
              key={openId}
              openId={openId}
              label={formatLarkUserOpenId(availableUsers, appId, openId)}
              disabled={disabled}
              onRemove={removeOpenId}
            />
          ))}
        </View>
      ) : (
        <Text style={settingsStyles.rowHint}>尚未选择用户。</Text>
      )}
      {error ? (
        <>
          <Text style={settingsStyles.rowError}>{error}</Text>
          {renderErrorAction?.(error, () => setError(null))}
        </>
      ) : null}
    </Field>
  );
}

interface LarkChatDirectoryFieldProps {
  label: string;
  hint?: string;
  appId: string;
  chatId: string;
  chats: readonly LarkDirectoryChat[];
  disabled?: boolean;
  allowDirectChatId?: boolean;
  testID?: string;
  onChange: (chatId: string) => void;
  resolveChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
  renderErrorAction?: (message: string, clearError: () => void) => ReactNode;
}

export function LarkChatDirectoryField({
  label,
  hint,
  appId,
  chatId,
  chats,
  disabled = false,
  allowDirectChatId = false,
  testID,
  onChange,
  resolveChats,
  renderErrorAction,
}: LarkChatDirectoryFieldProps) {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<LarkDirectoryChat[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [resolving, setResolving] = useState(false);
  const searchScope = useRef({ appId, resolveChats });
  if (searchScope.current.appId !== appId || searchScope.current.resolveChats !== resolveChats)
    searchScope.current = { appId, resolveChats };
  useEffect(() => {
    setMatches([]);
    setError(null);
    setResolving(false);
  }, [appId, resolveChats]);
  const selected = findLarkDirectoryChat(chats, appId, chatId);
  const options = useMemo<SelectFieldOption<string>[]>(
    () =>
      matches.map((chat) => ({
        id: `${chat.appId}:${chat.chatId}`,
        value: chat.chatId,
        label: formatLarkChatLabel(chat),
      })),
    [matches],
  );
  const selectedDisplay = useMemo<SelectFieldDisplay | null>(() => {
    const match = matches.find((chat) => chat.chatId === chatId) ?? selected;
    return match
      ? {
          label: formatLarkChatLabel(match),
        }
      : null;
  }, [chatId, matches, selected]);

  const handleResolve = useCallback(async () => {
    if (!appId.trim()) {
      setError("请先选择已连接的飞书身份");
      return;
    }
    if (!query.trim()) {
      setError("请输入群名称或群聊 ID");
      return;
    }
    const normalizedQuery = query.trim();
    if (allowDirectChatId && /^oc_[a-zA-Z0-9]+$/u.test(normalizedQuery)) {
      setMatches([
        {
          appId: appId.trim(),
          chatId: normalizedQuery,
          groupId: normalizedQuery,
          name: "飞书群",
          updatedAt: new Date().toISOString(),
        },
      ]);
      onChange(normalizedQuery);
      setQuery("");
      setError(null);
      return;
    }
    setResolving(true);
    setError(null);
    const currentScope = searchScope.current;
    try {
      const resolved = await resolveChats(appId.trim(), normalizedQuery);
      if (searchScope.current !== currentScope) return;
      setMatches(resolved);
      if (resolved.length === 0) setError(`未找到当前身份可见的群聊：${normalizedQuery}`);
      if (resolved.length === 1) {
        onChange(resolved[0]!.chatId);
        setQuery("");
      }
    } catch (resolveError) {
      if (searchScope.current !== currentScope) return;
      setError(resolveError instanceof Error ? resolveError.message : String(resolveError));
      setMatches([]);
    } finally {
      if (searchScope.current === currentScope) setResolving(false);
    }
  }, [allowDirectChatId, appId, onChange, query, resolveChats]);
  const handleClear = useCallback(() => onChange(""), [onChange]);

  return (
    <Field label={label} hint={hint} testID={testID}>
      <View style={styles.lookupRow}>
        <FormTextInput
          value={query}
          onChangeText={setQuery}
          placeholder="输入群名称或群聊 ID"
          editable={!disabled && !resolving}
          style={styles.lookupInput}
          onSubmitEditing={handleResolve}
        />
        <Button
          size="sm"
          variant="outline"
          onPress={handleResolve}
          loading={resolving}
          disabled={disabled || resolving}
        >
          查询群聊
        </Button>
      </View>
      {options.length > 1 ? (
        <SelectField
          label="选择匹配的群聊"
          value={chatId || null}
          selectedDisplay={selectedDisplay}
          options={options}
          onChange={onChange}
          placeholder="请选择群聊"
          emptyText="未找到可见群聊"
          disabled={disabled}
          searchable
        />
      ) : null}
      {chatId ? (
        <View style={styles.selectionRow}>
          <Text style={styles.selectionText} selectable>
            {formatLarkChatId(chats, appId, chatId)}
          </Text>
          <Button size="sm" variant="ghost" onPress={handleClear} disabled={disabled}>
            移除
          </Button>
        </View>
      ) : (
        <Text style={settingsStyles.rowHint}>尚未选择群聊。</Text>
      )}
      {error ? (
        <>
          <Text style={settingsStyles.rowError}>{error}</Text>
          {renderErrorAction?.(error, () => setError(null))}
        </>
      ) : null}
    </Field>
  );
}

const styles = StyleSheet.create((theme) => ({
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
  selectionList: {
    gap: theme.spacing[1],
  },
  selectionRow: {
    alignItems: "center",
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.md,
    flexDirection: "row",
    gap: theme.spacing[2],
    justifyContent: "space-between",
    minWidth: 0,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  selectionText: {
    color: theme.colors.foreground,
    flex: 1,
    flexShrink: 1,
    fontSize: theme.fontSize.sm,
  },
}));
