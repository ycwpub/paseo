import { useCallback, useMemo } from "react";
import { View } from "react-native";
import type {
  UsageScopeQuery,
  UsageScopeReport,
} from "@getpaseo/protocol/usage/usage-scope-messages";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { usageStyles as styles } from "./usage-report-view";
import { objectLabel, periods, scopeLabels, type Scope } from "./usage-scope-model";

type Subject = UsageScopeReport["objects"]["tasks"][number];
type Change = (patch: Partial<UsageScopeQuery>) => void;
const emptyObjects: Subject[] = [];
const emptyValues: string[] = [];
const objectLabels = { project: "Project 筛选", bot: "机器人筛选", task: "任务筛选" };
const rankOptions = [
  { id: "inputTokens", value: "inputTokens", label: "输入 Token" },
  { id: "outputTokens", value: "outputTokens", label: "输出 Token" },
  { id: "totalCostUsd", value: "totalCostUsd", label: "已知金额" },
  { id: "calls", value: "calls", label: "调用次数" },
] satisfies { id: string; value: NonNullable<UsageScopeQuery["rankBy"]>; label: string }[];
const filterFields = { project: "projectId", bot: "botId", task: "taskId" } as const;
function subjectKey(value: Subject | undefined) {
  return value ? JSON.stringify([value.id, value.taskType]) : "all";
}
function selectedSubject(
  objects: Subject[],
  id: string | null | undefined,
  taskType?: UsageScopeQuery["taskType"],
) {
  if (id === undefined) return undefined;
  return (
    objects.find((o) => o.id === id && (!taskType || o.taskType === taskType)) ?? {
      id,
      name: null,
      taskType: taskType ?? null,
    }
  );
}
export function ScopeChoice({
  scope,
  current,
  change,
}: {
  scope: Scope;
  current: Scope;
  change: Change;
}) {
  const select = useCallback(() => change({ scope }), [change, scope]);
  return (
    <Button variant={scope === current ? "default" : "outline"} onPress={select}>
      {scopeLabels[scope]}
    </Button>
  );
}
export function PeriodChoice({
  period,
  onSelect,
}: {
  period: keyof typeof periods;
  onSelect: (period: keyof typeof periods) => void;
}) {
  const select = useCallback(() => onSelect(period), [onSelect, period]);
  return (
    <Button size="sm" variant="outline" onPress={select}>
      {periods[period]}
    </Button>
  );
}
function ObjectFilter({
  scope,
  objects,
  query,
  change,
}: {
  scope: Scope;
  objects: Subject[];
  query: UsageScopeQuery;
  change: Change;
}) {
  const field = filterFields[scope];
  const value = selectedSubject(
    objects,
    query[field],
    scope === "task" ? query.taskType : undefined,
  );
  const display = useMemo(() => ({ label: value ? objectLabel(value) : "全部" }), [value]);
  const options = useMemo(
    () => [
      { id: "all", value: undefined, label: "全部" },
      ...objects.map((o) => ({ id: subjectKey(o), value: o, label: objectLabel(o) })),
    ],
    [objects],
  );
  const select = useCallback(
    (o: Subject | undefined) => {
      if (scope === "task") change({ taskId: o?.id, taskType: o?.taskType ?? undefined });
      else change({ [field]: o?.id });
    },
    [change, field, scope],
  );
  return (
    <View style={styles.field}>
      <SelectField
        label={objectLabels[scope]}
        value={value ?? null}
        selectedDisplay={display}
        options={options}
        onChange={select}
        placeholder="全部"
        emptyText="暂无对象"
        searchable
        searchPlaceholder="搜索名称或 ID"
        getValueKey={subjectKey}
      />
    </View>
  );
}
function TextFilter({
  field,
  values,
  query,
  change,
}: {
  field: "provider" | "model";
  values: string[];
  query: UsageScopeQuery;
  change: Change;
}) {
  const label = field === "provider" ? "Provider" : "模型";
  const value = query[field];
  const display = useMemo(() => ({ label: value || "全部" }), [value]);
  const options = useMemo(
    () => [
      { id: "all", value: "", label: "全部" },
      ...values.map((v) => ({ id: v, value: v, label: v })),
    ],
    [values],
  );
  const select = useCallback((v: string) => change({ [field]: v || undefined }), [change, field]);
  return (
    <View style={styles.field}>
      <SelectField
        label={label}
        value={value ?? ""}
        selectedDisplay={display}
        options={options}
        onChange={select}
        placeholder="全部"
        emptyText="暂无选项"
        searchable
        searchPlaceholder={`搜索${label}`}
      />
    </View>
  );
}
function FilterChip({
  label,
  field,
  change,
}: {
  label: string;
  field: keyof typeof filterFields | "provider" | "model";
  change: Change;
}) {
  const remove = useCallback(() => {
    if (field === "task") change({ taskId: undefined, taskType: undefined });
    else if (field === "project" || field === "bot") change({ [filterFields[field]]: undefined });
    else change({ [field]: undefined });
  }, [change, field]);
  return (
    <Button size="sm" variant="outline" onPress={remove}>
      {label}
    </Button>
  );
}
function SelectedFilters({
  query,
  objects,
  change,
}: {
  query: UsageScopeQuery;
  objects?: UsageScopeReport["objects"];
  change: Change;
}) {
  return (
    <View style={styles.row}>
      {(Object.keys(filterFields) as Scope[])
        .filter((scope) => query[filterFields[scope]] !== undefined)
        .map((scope) => {
          const value = selectedSubject(
            objects?.[`${scope}s`] ?? emptyObjects,
            query[filterFields[scope]],
            scope === "task" ? query.taskType : undefined,
          )!;
          return (
            <FilterChip
              key={scope}
              field={scope}
              label={`移除${scope === "project" ? " Project" : scopeLabels[scope]}：${objectLabel(value)}`}
              change={change}
            />
          );
        })}
      {query.provider && (
        <FilterChip field="provider" label={`移除 Provider：${query.provider}`} change={change} />
      )}
      {query.model && (
        <FilterChip field="model" label={`移除模型：${query.model}`} change={change} />
      )}
    </View>
  );
}
export function UsageScopeFilters({
  query,
  objects,
  change,
}: {
  query: UsageScopeQuery;
  objects?: UsageScopeReport["objects"];
  change: Change;
}) {
  const rankBy = query.rankBy ?? "inputTokens";
  const display = useMemo(
    () => ({ label: rankOptions.find((o) => o.value === rankBy)!.label }),
    [rankBy],
  );
  const rank = useCallback(
    (value: NonNullable<UsageScopeQuery["rankBy"]>) => change({ rankBy: value }),
    [change],
  );
  return (
    <>
      <View style={styles.row}>
        <ObjectFilter
          scope="project"
          objects={objects?.projects ?? emptyObjects}
          query={query}
          change={change}
        />
        <ObjectFilter
          scope="bot"
          objects={objects?.bots ?? emptyObjects}
          query={query}
          change={change}
        />
        <ObjectFilter
          scope="task"
          objects={objects?.tasks ?? emptyObjects}
          query={query}
          change={change}
        />
        <TextFilter
          field="provider"
          values={objects?.providers ?? emptyValues}
          query={query}
          change={change}
        />
        <TextFilter
          field="model"
          values={objects?.models ?? emptyValues}
          query={query}
          change={change}
        />
        <View style={styles.field}>
          <SelectField
            label="排序"
            value={rankBy}
            selectedDisplay={display}
            options={rankOptions}
            onChange={rank}
            placeholder="排序"
            emptyText="暂无选项"
          />
        </View>
      </View>
      <SelectedFilters query={query} objects={objects} change={change} />
    </>
  );
}
