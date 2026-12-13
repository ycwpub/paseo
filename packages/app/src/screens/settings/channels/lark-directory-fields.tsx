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
  formatLarkChatIdentity,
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
  selectedName?: string | null;
  hydrateSelected?: boolean;
  disabled?: boolean;
  allowDirectChatId?: boolean;
  testID?: string;
  onChange: (chatId: string, chat?: LarkDirectoryChat) => void;
  resolveChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
  renderErrorAction?: (message: string, clearError: () => void) => ReactNode;
}

function chatDisplayName(name: string | null | undefined, chatId: string): string | null {
  const trimmed = name?.trim();
  return trimmed && trimmed !== chatId ? trimmed : null;
}

function preferredChat(
  known: LarkDirectoryChat | null,
  hydrated: LarkDirectoryChat | null,
): LarkDirectoryChat | null {
  if (known && chatDisplayName(known.name, known.chatId)) return known;
  return hydrated ?? known;
}

function selectedChatLabel(
  chat: LarkDirectoryChat | null,
  name: string | null | undefined,
  chatId: string,
): string {
  return formatLarkChatIdentity({ name: chatDisplayName(chat?.name, chatId) ?? name, chatId });
}

export function LarkChatDirectoryField({
  label,
  hint,
  appId,
  chatId,
  chats,
  selectedName,
  hydrateSelected = false,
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
  const selectionScope = searchScope.current;
  const [hydrated, setHydrated] = useState<{
    scope: typeof selectionScope;
    chat: LarkDirectoryChat;
  } | null>(null);
  useEffect(() => {
    setMatches([]);
    setError(null);
    setResolving(false);
  }, [appId, resolveChats]);
  const known =
    findLarkDirectoryChat(matches, appId, chatId) ?? findLarkDirectoryChat(chats, appId, chatId);
  const selected = preferredChat(
    known,
    hydrated?.scope === selectionScope && hydrated.chat.chatId === chatId ? hydrated.chat : null,
  );
  const selectedLabel = selectedChatLabel(selected, selectedName, chatId);
  const needsHydration = !chatDisplayName(selected?.name, chatId);
  useEffect(() => {
    if (
      !hydrateSelected ||
      disabled ||
      !appId ||
      !chatId ||
      chatDisplayName(selectedName, chatId) ||
      !needsHydration
    )
      return;
    let active = true;
    async function hydrate() {
      try {
        const resolved = await resolveChats(appId, chatId);
        if (!active || searchScope.current !== selectionScope) return;
        const chat = findLarkDirectoryChat(resolved, appId, chatId);
        if (chat) setHydrated({ scope: selectionScope, chat });
      } catch (resolveError) {
        if (active && searchScope.current === selectionScope)
          setError(resolveError instanceof Error ? resolveError.message : String(resolveError));
      }
    }
    void hydrate();
    return () => {
      active = false;
    };
  }, [
    appId,
    chatId,
    selectionScope,
    disabled,
    hydrateSelected,
    needsHydration,
    resolveChats,
    selectedName,
  ]);
  const options = useMemo<SelectFieldOption<string>[]>(
    () =>
      matches
        .filter((chat) => chat.appId === appId)
        .map((chat) => ({
          id: `${chat.appId}:${chat.chatId}`,
          value: chat.chatId,
          label: formatLarkChatLabel(chat),
        })),
    [appId, matches],
  );
  const selectedDisplay = useMemo<SelectFieldDisplay | null>(() => {
    return chatId ? { label: selectedLabel } : null;
  }, [chatId, selectedLabel]);
  const handleSelect = useCallback(
    (id: string) => onChange(id, findLarkDirectoryChat(matches, appId, id) ?? undefined),
    [appId, matches, onChange],
  );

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
      const resolved = (await resolveChats(appId.trim(), normalizedQuery)).filter(
        (chat) => chat.appId === appId.trim(),
      );
      if (searchScope.current !== currentScope) return;
      setMatches(resolved);
      if (resolved.length === 0) setError(`未找到当前身份可见的群聊：${normalizedQuery}`);
      if (resolved.length === 1) {
        onChange(resolved[0]!.chatId, resolved[0]);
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
          onChange={handleSelect}
          placeholder="请选择群聊"
          emptyText="未找到可见群聊"
          disabled={disabled}
          searchable
        />
      ) : null}
      {chatId ? (
        <View style={styles.selectionRow}>
          <Text style={styles.selectionText} selectable>
            {selectedLabel}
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
