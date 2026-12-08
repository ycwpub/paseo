import type { LarkTaskListScope } from "@getpaseo/protocol/messages";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";

const OPTIONS: SelectFieldOption<LarkTaskListScope>[] = [
  { id: "processed", value: "processed", label: "仅最终处理的消息（默认）" },
  { id: "group_whitelist", value: "group_whitelist", label: "命中群白名单即展示" },
  { id: "group_user_whitelist", value: "group_user_whitelist", label: "命中群/用户白名单即展示" },
  {
    id: "group_user_message_whitelist",
    value: "group_user_message_whitelist",
    label: "命中群/用户/消息白名单即展示",
  },
];

export function LarkTaskListScopeField({
  value,
  onChange,
  supported,
}: {
  value: LarkTaskListScope;
  onChange: (value: LarkTaskListScope) => void;
  supported: boolean;
}) {
  return (
    <SelectField
      label="任务列表范围"
      hint={
        supported
          ? "控制何时保留任务记录；后续规则仍决定是否处理，未通过时展示跳过原因。"
          : "当前主机尚未支持任务列表范围，请升级 daemon 后修改。"
      }
      value={value}
      options={OPTIONS}
      selectedDisplay={OPTIONS.find((option) => option.value === value) ?? null}
      onChange={onChange}
      disabled={!supported}
      placeholder="选择任务列表范围"
      emptyText="暂无任务列表范围"
      searchable={false}
    />
  );
}
