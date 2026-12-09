import { useCallback } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  LarkDirectory,
  LarkDirectoryChat,
  LarkDirectoryUser,
  LarkGroupMessageProcessorProcessingType,
  LarkSubstituteAudienceRuleGroup,
  LarkSubstituteMessageRule,
  LarkSubstituteTimeRange,
} from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { settingsStyles } from "@/styles/settings";
import type { ProcessorRuleFields } from "./lark-group-message-processor-form-model";
import {
  LarkSubstituteAudienceRuleListEditor,
  LarkSubstituteMessageRuleListEditor,
} from "./lark-substitute-rule-list-editor";
import { WeekdayMultiSelectField } from "./weekday-multi-select-field";

const EMPTY_USERS: LarkDirectoryUser[] = [];
const EMPTY_CHATS: LarkDirectoryChat[] = [];
const EMPTY_TIME_RANGES: LarkSubstituteTimeRange[] = [];
let nextTimeRangeId = 0;

interface RulesFieldsProps {
  fields: ProcessorRuleFields;
  appId: string;
  directory: LarkDirectory | null;
  resolveDirectoryUsers: (appId: string, emails: string[]) => Promise<LarkDirectoryUser[]>;
  resolveDirectoryChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
  disabled: boolean;
  inputSupported?: boolean;
  onChange: (fields: ProcessorRuleFields) => void;
}

type AudienceField = "audienceAllowRuleGroups" | "audienceDenyRuleGroups";
type MessageField = "messageAllowlist" | "messageDenylist";

interface ListCopy<T> {
  field: T;
  label: string;
  hint: string;
}

const AUDIENCE_FIELDS: ListCopy<AudienceField>[] = [
  {
    field: "audienceAllowRuleGroups",
    label: "用户/群白名单",
    hint: "每个名单内：第一层任一群范围命中，且第二层任一用户命中。多个名单之间任一命中即可；空白名单不处理消息。",
  },
  {
    field: "audienceDenyRuleGroups",
    label: "用户/群黑名单",
    hint: "任一名单同时命中群范围和用户范围即不处理，优先级高于白名单。",
  },
];
const MESSAGE_FIELDS: ListCopy<MessageField>[] = [
  {
    field: "messageAllowlist",
    label: "消息白名单",
    hint: "配置后消息必须命中至少一条（AI 语义 / 正则 / Python 脚本）；空列表不限制。",
  },
  {
    field: "messageDenylist",
    label: "消息黑名单",
    hint: "命中任意一条即不处理，优先级高于消息白名单。",
  },
];

function AudienceListField({
  copy,
  props,
}: {
  copy: ListCopy<AudienceField>;
  props: RulesFieldsProps;
}) {
  const { onChange } = props;
  const change = useCallback(
    (groups: LarkSubstituteAudienceRuleGroup[]) => onChange({ [copy.field]: groups }),
    [copy.field, onChange],
  );
  const enable = useCallback(() => change([]), [change]);
  const groups = props.fields[copy.field];
  const disabled = props.disabled || !props.appId;
  if (groups === undefined) {
    return (
      <View style={styles.section}>
        <Text style={settingsStyles.rowTitle}>{copy.label}</Text>
        <Text style={settingsStyles.rowHint}>
          旧配置尚未启用此名单，保留原过滤行为。{copy.hint}
        </Text>
        <Button size="sm" variant="outline" onPress={enable} disabled={disabled}>
          启用{copy.label}
        </Button>
      </View>
    );
  }
  return (
    <LarkSubstituteAudienceRuleListEditor
      label={copy.label}
      hint={copy.hint}
      ruleGroups={groups}
      appId={props.appId}
      users={props.directory?.users ?? EMPTY_USERS}
      chats={props.directory?.chats ?? EMPTY_CHATS}
      resolveUsers={props.resolveDirectoryUsers}
      resolveChats={props.resolveDirectoryChats}
      disabled={disabled}
      groupOnly
      onChange={change}
    />
  );
}

function MessageListField({
  copy,
  props,
}: {
  copy: ListCopy<MessageField>;
  props: RulesFieldsProps;
}) {
  const { onChange } = props;
  const change = useCallback(
    (rules: LarkSubstituteMessageRule[]) => onChange({ [copy.field]: rules }),
    [copy.field, onChange],
  );
  const enable = useCallback(() => change([]), [change]);
  const rules = props.fields[copy.field];
  if (rules === undefined) {
    return (
      <View style={styles.section}>
        <Text style={settingsStyles.rowTitle}>{copy.label}</Text>
        <Text style={settingsStyles.rowHint}>旧配置尚未启用此名单。{copy.hint}</Text>
        <Button size="sm" variant="outline" onPress={enable} disabled={props.disabled}>
          启用{copy.label}
        </Button>
      </View>
    );
  }
  return (
    <LarkSubstituteMessageRuleListEditor
      label={copy.label}
      hint={copy.hint}
      rules={rules}
      disabled={props.disabled}
      inputSupported={props.inputSupported}
      onChange={change}
    />
  );
}

function TimeRangeField({
  range,
  ranges,
  disabled,
  onChange,
}: {
  range: LarkSubstituteTimeRange;
  ranges: LarkSubstituteTimeRange[];
  disabled: boolean;
  onChange: (ranges: LarkSubstituteTimeRange[]) => void;
}) {
  const change = useCallback(
    (next: LarkSubstituteTimeRange) =>
      onChange(ranges.map((current) => (current.id === range.id ? next : current))),
    [onChange, range.id, ranges],
  );
  const setWeekdays = useCallback(
    (weekdays: number[]) => change({ ...range, weekdays }),
    [change, range],
  );
  const setStart = useCallback(
    (startTime: string) => change({ ...range, startTime }),
    [change, range],
  );
  const setEnd = useCallback((endTime: string) => change({ ...range, endTime }), [change, range]);
  const setTimezone = useCallback(
    (timezone: string) => change({ ...range, timezone }),
    [change, range],
  );
  const remove = useCallback(
    () => onChange(ranges.filter((current) => current.id !== range.id)),
    [onChange, range.id, ranges],
  );
  return (
    <View style={styles.section}>
      <View style={styles.inlineFields}>
        <WeekdayMultiSelectField value={range.weekdays} onChange={setWeekdays} />
        <Field label="开始时间">
          <FormTextInput
            value={range.startTime}
            onChangeText={setStart}
            placeholder="09:00"
            accessibilityLabel="开始时间"
            editable={!disabled}
          />
        </Field>
        <Field label="结束时间">
          <FormTextInput
            value={range.endTime}
            onChangeText={setEnd}
            placeholder="18:00"
            accessibilityLabel="结束时间"
            editable={!disabled}
          />
        </Field>
        <Field label="时区">
          <FormTextInput
            value={range.timezone}
            onChangeText={setTimezone}
            accessibilityLabel="时区"
            editable={!disabled}
          />
        </Field>
      </View>
      <Button size="sm" variant="ghost" onPress={remove} disabled={disabled}>
        删除时间段
      </Button>
    </View>
  );
}

export function LarkGroupMessageProcessorRulesFields(props: RulesFieldsProps) {
  const { onChange } = props;
  const ranges = props.fields.activeTimeRanges ?? EMPTY_TIME_RANGES;
  const changeRanges = useCallback(
    (activeTimeRanges: LarkSubstituteTimeRange[]) => onChange({ activeTimeRanges }),
    [onChange],
  );
  const addRange = useCallback(() => {
    nextTimeRangeId += 1;
    changeRanges([
      ...ranges,
      {
        id: `time-${Date.now()}-${nextTimeRangeId}`,
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        startTime: "",
        endTime: "",
        timezone: "Asia/Shanghai",
      },
    ]);
  }, [changeRanges, ranges]);
  return (
    <View style={styles.section}>
      <Text style={settingsStyles.rowHint}>
        发送者范围统一由用户/群黑白名单控制，仅处理机器人已加入群中符合过滤规则的消息，始终排除私聊和当前机器人自身消息。
      </Text>
      {AUDIENCE_FIELDS.map((copy) => (
        <AudienceListField key={copy.field} copy={copy} props={props} />
      ))}
      {MESSAGE_FIELDS.map((copy) => (
        <MessageListField key={copy.field} copy={copy} props={props} />
      ))}
      <Text style={settingsStyles.rowTitle}>生效时间段（未配置表示全天）</Text>
      {ranges.map((range) => (
        <TimeRangeField
          key={range.id}
          range={range}
          ranges={ranges}
          disabled={props.disabled}
          onChange={changeRanges}
        />
      ))}
      <Button
        size="sm"
        variant="outline"
        onPress={addRange}
        disabled={props.disabled || ranges.length >= 32}
      >
        添加时间段
      </Button>
    </View>
  );
}

export function LarkGroupMessageProcessorPromptHelp({
  processingType = "ai",
}: {
  processingType?: LarkGroupMessageProcessorProcessingType;
}) {
  return (
    <View style={styles.section}>
      <Text style={settingsStyles.rowHint}>
        {
          "回答提示词和 Bash 脚本均支持变量：{{message}} 是飞书原始 message 对象的 JSON；{{message_text}} 是归一化消息正文。"
        }
      </Text>
      <Text style={settingsStyles.rowHint}>
        {
          "其他内置变量：{{chat_id}}、{{chat_name}}、{{message_id}}、{{message_time}}、{{sender_open_id}}、{{sender_name}}、{{context}}、{{processor_name}}。"
        }
      </Text>
      {processingType === "bash" ? (
        <>
          <Text style={settingsStyles.rowHint}>
            Bash 支持 AI 消息规则和 AI 群分类。配置 Agent 后先判断黑白名单，通过后执行脚本；
            判断失败时任务失败，可重试。仅使用正则或 Python 规则时不创建 Agent。
          </Text>
          <Text style={settingsStyles.rowHint}>
            占位符不要额外包裹单引号或双引号，也不要用于命令名；宿主将其替换为完整的 Bash
            字符串字面量。未知变量或数据缺失会使任务失败。
          </Text>
          <Text style={settingsStyles.rowHint}>
            {
              "使用 name={{变量名}} 普通字符串赋值；含占位符的脚本不支持 declare、typeset、local、readonly、let 或算术写法。"
            }
          </Text>
          <Text style={settingsStyles.rowHint}>
            stdout/stderr
            仅记录到任务，不会自动发送到群。需要回复时由脚本显式发送；业务失败应返回非零退出码。
          </Text>
        </>
      ) : null}
      <Text style={settingsStyles.rowHint}>
        {
          "Project 变量支持原始名称和 snake_case 别名，例如 service.owner 可写为 {{service.owner}} 或 {{service_owner}}。内置变量优先。"
        }
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.spacing[2] },
  inlineFields: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[3] },
}));
