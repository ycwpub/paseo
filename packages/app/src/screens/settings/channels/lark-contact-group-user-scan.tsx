/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Candidate rows bind selection to their Open ID. */
import { formatSystemDateTime } from "@/utils/system-clock";
import { type ComponentProps, useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { PressHighlight } from "@/components/ui/press-highlight";
import { StyleSheet } from "react-native-unistyles";
import type {
  LarkDirectoryChat,
  LarkDirectoryGroupUserScanRange,
  LarkDirectoryRecentGroupUser,
  LarkDirectoryUser,
} from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { LarkChatDirectoryField } from "./lark-directory-fields";
import { parseLarkContactGroupUserScanRange } from "./lark-contact-group-user-scan-range";

function formatMessageTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : formatSystemDateTime(date);
}

function CandidateCheckbox({
  selected,
  disabled,
  label,
  onPress,
}: {
  selected: boolean;
  disabled: boolean;
  label: string;
  onPress: () => void;
}) {
  const accessibilityState = useMemo(() => ({ checked: selected, disabled }), [disabled, selected]);
  return (
    <PressHighlight
      highlightStyle={styles.pressHighlight}
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={accessibilityState}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.checkbox,
        selected && styles.checkboxSelected,
        disabled && styles.checkboxDisabled,
      ]}
    >
      {selected ? <Text style={styles.checkmark}>✓</Text> : null}
    </PressHighlight>
  );
}

function CandidateRow({
  candidate,
  selected,
  onToggle,
}: {
  candidate: LarkDirectoryRecentGroupUser;
  selected: boolean;
  onToggle: (openId: string) => void;
}) {
  const handleToggle = useCallback(() => onToggle(candidate.openId), [candidate.openId, onToggle]);
  return (
    <View style={settingsStyles.row}>
      <CandidateCheckbox
        selected={selected}
        disabled={candidate.inDirectory}
        label={`选择 ${candidate.displayName?.trim() || "未识别用户"}（${candidate.openId}）`}
        onPress={handleToggle}
      />
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle}>{candidate.displayName?.trim() || "未识别用户"}</Text>
        <Text selectable style={settingsStyles.rowHint}>
          ou_id：{candidate.openId}
        </Text>
        <Text style={styles.messageText}>最新消息：{candidate.latestMessageContent}</Text>
        <Text style={settingsStyles.rowHint}>
          {formatMessageTime(candidate.latestMessageAt)} · 共 {candidate.messageCount} 条消息
        </Text>
      </View>
      {candidate.inDirectory ? <Text style={settingsStyles.rowHint}>已在通讯录</Text> : null}
    </View>
  );
}

function CandidateSelectionToolbar({
  allSelected,
  selectedCount,
  connected,
  adding,
  onToggleAll,
  onAddSelected,
}: {
  allSelected: boolean;
  selectedCount: number;
  connected: boolean;
  adding: boolean;
  onToggleAll: () => void;
  onAddSelected: () => void;
}) {
  return (
    <View style={styles.selectionToolbar}>
      <View style={styles.selectAll}>
        <CandidateCheckbox
          selected={allSelected}
          disabled={false}
          label="全选扫描候选用户"
          onPress={onToggleAll}
        />
        <Text style={settingsStyles.rowHint}>{allSelected ? "取消全选" : "全选未加入用户"}</Text>
      </View>
      <Button
        size="sm"
        variant="outline"
        onPress={onAddSelected}
        loading={adding}
        disabled={!connected || adding || selectedCount === 0}
        testID="host-page-lark-contact-group-add-selected"
      >
        加入通讯录（{selectedCount}）
      </Button>
    </View>
  );
}

export function LarkContactGroupUserScan({
  appId,
  chats,
  connected,
  resolveChats,
  onScan,
  onAdd,
}: {
  appId: string | null;
  chats: readonly LarkDirectoryChat[];
  connected: boolean;
  resolveChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
  onScan: (
    appId: string,
    chatId: string,
    range: LarkDirectoryGroupUserScanRange,
  ) => Promise<{
    users: LarkDirectoryUser[];
    candidates: LarkDirectoryRecentGroupUser[];
    scannedMessageCount: number;
  }>;
  onAdd: (candidate: LarkDirectoryRecentGroupUser) => Promise<LarkDirectoryUser>;
}) {
  const [chatId, setChatId] = useState<string | null>(null);
  const [days, setDays] = useState("7");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [scanning, setScanning] = useState(false);
  const [adding, setAdding] = useState(false);
  const [result, setResult] = useState<{
    candidates: LarkDirectoryRecentGroupUser[];
    scannedMessageCount: number;
  } | null>(null);
  const [selectedOpenIds, setSelectedOpenIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const handleChatIdChange = useCallback((value: string) => setChatId(value || null), []);
  const handleScan = useCallback(async () => {
    const normalizedAppId = appId?.trim();
    if (!normalizedAppId || !chatId) {
      setError("请选择飞书机器人和要扫描的群");
      return;
    }
    let range: LarkDirectoryGroupUserScanRange;
    try {
      range = parseLarkContactGroupUserScanRange({
        lookbackDays: days,
        startTime,
        endTime,
      });
    } catch (scanError) {
      setError(scanError instanceof Error ? scanError.message : String(scanError));
      return;
    }
    setScanning(true);
    setError(null);
    setNotice(null);
    try {
      const next = await onScan(normalizedAppId, chatId, range);
      setResult({
        candidates: next.candidates,
        scannedMessageCount: next.scannedMessageCount,
      });
      setSelectedOpenIds(new Set());
    } catch (scanError) {
      setResult(null);
      setSelectedOpenIds(new Set());
      setError(scanError instanceof Error ? scanError.message : String(scanError));
    } finally {
      setScanning(false);
    }
  }, [appId, chatId, days, endTime, onScan, startTime]);
  const handleToggle = useCallback((openId: string) => {
    setSelectedOpenIds((current) => {
      const next = new Set(current);
      if (next.has(openId)) next.delete(openId);
      else next.add(openId);
      return next;
    });
  }, []);
  const selectableOpenIds = useMemo(
    () =>
      result?.candidates.filter((candidate) => !candidate.inDirectory).map((user) => user.openId) ??
      [],
    [result?.candidates],
  );
  const allSelected =
    selectableOpenIds.length > 0 &&
    selectableOpenIds.every((openId) => selectedOpenIds.has(openId));
  const handleToggleAll = useCallback(() => {
    setSelectedOpenIds(allSelected ? new Set() : new Set(selectableOpenIds));
  }, [allSelected, selectableOpenIds]);
  const handleAddSelected = useCallback(async () => {
    if (!result || selectedOpenIds.size === 0) return;
    setAdding(true);
    setError(null);
    setNotice(null);
    const added = new Set<string>();
    try {
      for (const candidate of result.candidates) {
        if (!selectedOpenIds.has(candidate.openId) || candidate.inDirectory) continue;
        await onAdd(candidate);
        added.add(candidate.openId);
      }
      setResult((current) =>
        current
          ? {
              ...current,
              candidates: current.candidates.map((candidate) =>
                added.has(candidate.openId) ? { ...candidate, inDirectory: true } : candidate,
              ),
            }
          : null,
      );
      setSelectedOpenIds(new Set());
      setNotice(`已加入 ${added.size} 名联系人`);
    } catch (addError) {
      setError(addError instanceof Error ? addError.message : String(addError));
    } finally {
      setAdding(false);
    }
  }, [onAdd, result, selectedOpenIds]);

  return (
    <SettingsSection title="扫描群内用户">
      <View style={styles.formCard}>
        <Text style={settingsStyles.rowHint}>
          仅使用机器人身份读取已加入群的历史消息并生成候选列表；不发送消息，也不会在扫描时写入通讯录。
        </Text>
        <LarkChatDirectoryField
          label="飞书群"
          hint="可从本地群目录选择，或按群名称、oc_xxx 查询；机器人必须已加入该群。"
          appId={appId ?? ""}
          chatId={chatId ?? ""}
          chats={chats}
          onChange={handleChatIdChange}
          resolveChats={resolveChats}
          disabled={!connected || !appId}
          testID="host-page-lark-contact-group-scan-chat"
        />
        <Field
          label="最近时间范围（天）"
          hint="未填写下方开始和结束时间时，默认扫描最近 7 天。"
          error={error}
        >
          <FormTextInput
            value={days}
            onChangeText={setDays}
            keyboardType="number-pad"
            placeholder="7"
            testID="host-page-lark-contact-group-scan-days"
          />
        </Field>
        <View style={styles.rangeRow}>
          <View style={styles.rangeField}>
            <Field label="开始时间">
              <FormTextInput
                value={startTime}
                onChangeText={setStartTime}
                placeholder="YYYY-MM-DD HH:mm"
                testID="host-page-lark-contact-group-scan-start-time"
              />
            </Field>
          </View>
          <View style={styles.rangeField}>
            <Field label="结束时间">
              <FormTextInput
                value={endTime}
                onChangeText={setEndTime}
                placeholder="YYYY-MM-DD HH:mm"
                testID="host-page-lark-contact-group-scan-end-time"
              />
            </Field>
          </View>
        </View>
        <Button
          variant="outline"
          onPress={handleScan}
          loading={scanning}
          disabled={!connected || scanning || !appId || !chatId}
          testID="host-page-lark-contact-group-scan"
        >
          扫描群内用户
        </Button>
        {result ? (
          <View testID="host-page-lark-contact-group-scan-result">
            <Text style={settingsStyles.rowTitle}>
              已扫描 {result.scannedMessageCount} 条消息，发现 {result.candidates.length} 名用户
            </Text>
            {result.candidates.length > 0 ? (
              <>
                <CandidateSelectionToolbar
                  allSelected={allSelected}
                  selectedCount={selectedOpenIds.size}
                  connected={connected}
                  adding={adding}
                  onToggleAll={handleToggleAll}
                  onAddSelected={handleAddSelected}
                />
                <View style={settingsStyles.card}>
                  {result.candidates.map((candidate) => (
                    <CandidateRow
                      key={`${candidate.appId}:${candidate.openId}`}
                      candidate={candidate}
                      selected={selectedOpenIds.has(candidate.openId)}
                      onToggle={handleToggle}
                    />
                  ))}
                </View>
              </>
            ) : (
              <Text style={settingsStyles.rowHint}>指定时间范围内没有发现群内用户。</Text>
            )}
          </View>
        ) : null}
        {notice ? <Text style={settingsStyles.rowHint}>{notice}</Text> : null}
      </View>
    </SettingsSection>
  );
}

export function OptionalLarkContactGroupUserScan({
  supported,
  ...props
}: ComponentProps<typeof LarkContactGroupUserScan> & { supported: boolean }) {
  if (!supported) return null;
  return <LarkContactGroupUserScan {...props} />;
}

const styles = StyleSheet.create((theme) => ({
  pressHighlight: { backgroundColor: theme.colors.interactionHighlight },
  formCard: {
    gap: theme.spacing[4],
  },
  rangeRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[4],
  },
  rangeField: {
    flex: 1,
    minWidth: 220,
  },
  selectionToolbar: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
    justifyContent: "space-between",
    paddingVertical: theme.spacing[2],
  },
  selectAll: {
    alignItems: "center",
    flexDirection: "row",
    gap: theme.spacing[2],
  },
  checkbox: {
    alignItems: "center",
    borderColor: theme.colors.foregroundExtraMuted,
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1,
    height: 16,
    justifyContent: "center",
    width: 16,
  },
  checkboxSelected: {
    backgroundColor: theme.colors.primary,
    borderColor: theme.colors.primary,
  },
  checkboxDisabled: {
    opacity: 0.5,
  },
  checkmark: {
    color: theme.colors.primaryForeground,
    fontSize: theme.fontSize.sm,
  },
  messageText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[2],
  },
}));
