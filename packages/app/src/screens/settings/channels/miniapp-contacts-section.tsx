import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { MiniappContact } from "@getpaseo/protocol/messages";
import type { UseMiniappContactsResult } from "@/data/use-miniapp-contacts";
import { miniappContactsError } from "@/data/use-miniapp-contacts";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import { MiniappContactForm } from "./miniapp-contact-form";

export function MiniappContactDirectoryEntry({
  contacts,
  onOpen,
}: {
  contacts: UseMiniappContactsResult;
  onOpen: () => void;
}) {
  const count = contacts.directory?.contacts.length ?? 0;
  return (
    <View style={[settingsStyles.row, settingsStyles.rowBorder]}>
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle}>小程序联系人（{count}）</Text>
        <Text style={settingsStyles.rowHint}>手动维护小程序名称与 AppID，保存到当前 Host。</Text>
        {!contacts.supported ? (
          <Text style={settingsStyles.rowHint}>请更新 Host 以使用小程序联系人。</Text>
        ) : null}
        {contacts.isLoading ? (
          <Text style={settingsStyles.rowHint}>正在加载小程序通讯录…</Text>
        ) : null}
        {contacts.error ? <Text style={settingsStyles.rowError}>{contacts.error}</Text> : null}
      </View>
      <Button
        size="sm"
        variant="outline"
        disabled={!contacts.supported}
        onPress={onOpen}
        testID="host-page-miniapp-contacts-open"
      >
        管理
      </Button>
    </View>
  );
}

export function MiniappContactDirectoryPage({ contacts }: { contacts: UseMiniappContactsResult }) {
  if (!contacts.supported)
    return <Text style={settingsStyles.rowHint}>请更新 Host 以使用小程序联系人。</Text>;
  return <MiniappContactDirectoryContent key={contacts.scopeKey} contacts={contacts} />;
}

function Selection({
  selected,
  label,
  disabled,
  onPress,
}: {
  selected: boolean;
  label: string;
  disabled: boolean;
  onPress: () => void;
}) {
  const accessibilityState = useMemo(() => ({ checked: selected, disabled }), [selected, disabled]);
  return (
    <PressHighlight
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={accessibilityState}
      disabled={disabled}
      onPress={onPress}
      highlightStyle={styles.highlight}
      style={[styles.checkbox, selected && styles.selected]}
    >
      {selected ? <Text style={styles.checkmark}>✓</Text> : null}
    </PressHighlight>
  );
}

function ContactRow({
  contact,
  first,
  selected,
  disabled,
  onToggle,
  onEdit,
}: {
  contact: MiniappContact;
  first: boolean;
  selected: boolean;
  disabled: boolean;
  onToggle: (id: string) => void;
  onEdit: (contact: MiniappContact) => void;
}) {
  const toggle = useCallback(() => onToggle(contact.id), [contact.id, onToggle]);
  const edit = useCallback(() => onEdit(contact), [contact, onEdit]);
  return (
    <View style={first ? settingsStyles.row : [settingsStyles.row, settingsStyles.rowBorder]}>
      <Selection
        selected={selected}
        disabled={disabled}
        onPress={toggle}
        label={`选择小程序联系人 ${contact.name}（${contact.appId}）`}
      />
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle}>{contact.name}</Text>
        <Text selectable style={settingsStyles.rowHint}>
          AppID：{contact.appId}
        </Text>
      </View>
      <Button
        size="sm"
        variant="outline"
        onPress={edit}
        disabled={disabled}
        testID={`host-page-miniapp-contact-edit-${contact.id}`}
      >
        编辑
      </Button>
    </View>
  );
}

const EMPTY_CONTACTS: MiniappContact[] = [];

function getEmptyText(contacts: UseMiniappContactsResult, query: string): string {
  if (!contacts.directory) {
    if (!contacts.isConnected) return "连接 Host 后查看小程序通讯录。";
    if (contacts.isLoading) return "正在加载小程序通讯录…";
    return "暂时无法读取小程序通讯录，请重试。";
  }
  if (query.trim()) return "未找到匹配的小程序联系人";
  return "暂无小程序联系人";
}

function MiniappContactDirectoryContent({ contacts }: { contacts: UseMiniappContactsResult }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<MiniappContact | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const lock = useRef(false);
  const active = useRef(false);
  const latest = useRef(contacts);
  latest.current = contacts;
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const allContacts = contacts.directory?.contacts ?? EMPTY_CONTACTS;
  const matches = useMemo(() => {
    const search = query.trim().toLocaleLowerCase();
    return allContacts.filter((contact) =>
      [contact.name, contact.appId].some((value) => value.toLocaleLowerCase().includes(search)),
    );
  }, [allContacts, query]);
  const pageCount = Math.max(1, Math.ceil(matches.length / 10));
  const currentPage = Math.min(page, pageCount - 1);
  const visible = matches.slice(currentPage * 10, (currentPage + 1) * 10);
  const existingIds = new Set(allContacts.map((contact) => contact.id));
  const selectedIds = [...selected].filter((id) => existingIds.has(id));
  const allVisibleSelected =
    visible.length > 0 && visible.every((contact) => selected.has(contact.id));
  const busy = deleting || contacts.isMutating;
  const search = useCallback((value: string) => {
    setQuery(value);
    setPage(0);
  }, []);
  const toggle = useCallback((id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const toggleAll = useCallback(() => {
    setSelected((current) => {
      const next = new Set(current);
      for (const contact of visible) {
        if (allVisibleSelected) next.delete(contact.id);
        else next.add(contact.id);
      }
      return next;
    });
  }, [allVisibleSelected, visible]);
  const cancelEdit = useCallback(() => setEditing(null), []);
  const previous = useCallback(() => setPage(Math.max(0, currentPage - 1)), [currentPage]);
  const next = useCallback(
    () => setPage(Math.min(pageCount - 1, currentPage + 1)),
    [currentPage, pageCount],
  );
  const deleteSelected = useCallback(async () => {
    if (lock.current || busy || !contacts.isConnected || selectedIds.length === 0) return;
    lock.current = true;
    setDeleting(true);
    setError(null);
    setNotice(null);
    try {
      const confirmed = await confirmDialog({
        title: `删除 ${selectedIds.length} 个小程序联系人？`,
        message: "将从当前 Host 的通讯录中删除所选联系人。此操作无法撤销。",
        confirmLabel: "删除",
        cancelLabel: "取消",
        destructive: true,
      });
      if (!confirmed || !active.current) return;
      if (!latest.current.isConnected) throw new Error("Host 已断开连接，请连接后重试。");
      const ids = selectedIds.filter((id) =>
        latest.current.directory?.contacts.some((contact) => contact.id === id),
      );
      if (ids.length === 0) return;
      const saved = await contacts.remove(ids);
      if (!saved || !active.current) return;
      setSelected(new Set());
      setNotice(`已删除 ${ids.length} 个联系人`);
      if (editing && ids.includes(editing.id)) setEditing(null);
    } catch (failure) {
      if (active.current) setError(miniappContactsError(failure));
    } finally {
      lock.current = false;
      if (active.current) setDeleting(false);
    }
  }, [busy, contacts, editing, selectedIds]);

  const emptyText = getEmptyText(contacts, query);
  return (
    <View testID="host-page-miniapp-contacts">
      <View style={styles.intro}>
        <Text style={styles.title}>小程序联系人</Text>
        <Text style={settingsStyles.rowHint}>维护当前 Host 的小程序名称与 AppID。</Text>
      </View>
      {!contacts.isConnected ? (
        <Text style={settingsStyles.rowHint}>Host 已断开连接，连接恢复后可继续保存。</Text>
      ) : null}
      {contacts.error ? (
        <View style={styles.toolbar}>
          <Text style={settingsStyles.rowError}>{contacts.error}</Text>
          <Button
            size="sm"
            variant="outline"
            onPress={contacts.refetch}
            disabled={!contacts.isConnected || contacts.isLoading}
          >
            重试
          </Button>
        </View>
      ) : null}
      <SettingsSection title={editing ? "编辑小程序联系人" : "新增小程序联系人"}>
        <MiniappContactForm
          key={editing?.id ?? "create"}
          contact={editing}
          contacts={contacts}
          disabled={busy || contacts.isLoading}
          onCancel={cancelEdit}
        />
      </SettingsSection>
      <SettingsSection title="筛选联系人">
        <Field label="搜索">
          <FormTextInput
            initialValue={query}
            onChangeText={search}
            placeholder="搜索小程序名称或 AppID"
            testID="host-page-miniapp-contacts-search"
          />
        </Field>
      </SettingsSection>
      <SettingsSection title={`小程序联系人（${matches.length}）`}>
        <View style={settingsStyles.card}>
          <View style={styles.toolbar}>
            <View style={styles.selectAll}>
              <Selection
                selected={allVisibleSelected}
                disabled={busy || visible.length === 0}
                label="全选当前页小程序联系人"
                onPress={toggleAll}
              />
              <Text style={settingsStyles.rowHint}>
                {allVisibleSelected ? "取消全选" : "全选当前页"}
              </Text>
            </View>
            <Button
              size="sm"
              variant="destructive"
              loading={deleting}
              disabled={!contacts.isConnected || busy || selectedIds.length === 0}
              onPress={deleteSelected}
              testID="host-page-miniapp-contacts-delete-selected"
            >
              批量删除（{selectedIds.length}）
            </Button>
          </View>
          {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
          {notice ? <Text style={settingsStyles.rowHint}>{notice}</Text> : null}
          {visible.map((contact, index) => (
            <ContactRow
              key={contact.id}
              contact={contact}
              first={index === 0}
              selected={selected.has(contact.id)}
              disabled={busy}
              onToggle={toggle}
              onEdit={setEditing}
            />
          ))}
          {visible.length === 0 ? (
            <View style={settingsStyles.row}>
              <Text style={settingsStyles.rowHint}>{emptyText}</Text>
            </View>
          ) : null}
          {pageCount > 1 ? (
            <View style={styles.pagination}>
              <Button size="sm" variant="outline" onPress={previous} disabled={currentPage === 0}>
                上一页
              </Button>
              <Text style={settingsStyles.rowHint}>
                第 {currentPage + 1} / {pageCount} 页
              </Text>
              <Button
                size="sm"
                variant="outline"
                onPress={next}
                disabled={currentPage === pageCount - 1}
              >
                下一页
              </Button>
            </View>
          ) : null}
        </View>
      </SettingsSection>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  intro: { gap: theme.spacing[3], marginBottom: theme.spacing[6] },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.xl,
    fontWeight: theme.fontWeight.medium,
  },
  highlight: { backgroundColor: theme.colors.interactionHighlight },
  toolbar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    padding: theme.spacing[4],
  },
  pagination: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[3],
    padding: theme.spacing[3],
  },
  selectAll: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  checkbox: {
    alignItems: "center",
    justifyContent: "center",
    width: 16,
    height: 16,
    borderWidth: 1,
    borderColor: theme.colors.foregroundExtraMuted,
    borderRadius: theme.borderRadius.sm,
  },
  selected: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  checkmark: { color: theme.colors.primaryForeground, fontSize: theme.fontSize.sm },
}));
