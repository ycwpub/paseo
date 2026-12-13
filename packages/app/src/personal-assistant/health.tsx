/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- Versioned health forms bind explicit record identities. */
import { useState } from "react";
import { z } from "zod";
import {
  CreateIntakeSchema,
  UpdateIntakeSchema,
  CreateWorkoutSchema,
  UpdateWorkoutSchema,
  CreateProfileSchema,
  UpdateProfileSchema,
  type HealthGrant,
  type Intake,
  type Workout,
  type HealthProfile,
} from "@getpaseo/protocol/personal-domains";
import { usePersona, usePersonaAction, usePersonaQuery } from "./context";
import { OperationForm, type FormField } from "./operation-form";
import { requestKey } from "./rpc";
import { Button, Card, Feedback, Input, Panel, Text, styles, confirmRemove } from "./ui";
const intakeFields: FormField[] = [
  { key: "amount", label: "摄入量", kind: "number" },
  { key: "at", label: "摄入时间（ISO）" },
  { key: "note", label: "摄入备注" },
];
const workoutFields: FormField[] = [
  { key: "activity", label: "训练项目" },
  { key: "durationMinutes", label: "训练分钟", kind: "number" },
  { key: "at", label: "训练时间（ISO）" },
  { key: "note", label: "训练备注" },
];
const profileFields: FormField[] = [
  { key: "birthYear", label: "出生年份", kind: "number" },
  { key: "heightCm", label: "身高（厘米）", kind: "number" },
  { key: "note", label: "档案备注" },
];
function HealthForm({
  operation,
  title,
  schema,
  fields,
  fixed = {},
  initial = {},
}: {
  operation: string;
  title: string;
  schema: z.ZodType;
  fields: FormField[];
  fixed?: object;
  initial?: Record<string, string>;
}) {
  const [id] = useState(() => requestKey("health"));
  const [now] = useState(() => new Date().toISOString());
  return (
    <OperationForm
      module="domains"
      operation={operation}
      title={title}
      schema={schema}
      fields={fields}
      fixed={{ id, expectedVersion: 0, ...fixed }}
      initial={{ at: now, note: "", ...initial }}
    />
  );
}
export function Health() {
  const { capabilities } = usePersona();
  if (capabilities.health !== true)
    return (
      <Panel title="健康权限">
        <Text style={styles.muted}>缺少明确健康授权绑定；未读取或写入健康数据。</Text>
      </Panel>
    );
  return <HealthRecords />;
}
function HealthRecords() {
  const grants = usePersonaQuery<HealthGrant[]>("domains", "health.grants");
  const intakes = usePersonaQuery<Intake[]>("domains", "health.listIntakes");
  const workouts = usePersonaQuery<Workout[]>("domains", "health.listWorkouts");
  const summary = usePersonaQuery<{
    waterMl: number;
    proteinG: number;
    workoutMinutes: number;
    workoutCount: number;
  }>("domains", "health.summary");
  const action = usePersonaAction("domains");
  const [grantId, setGrantId] = useState("");
  const [profileId, setProfileId] = useState("");
  const [lookup, setLookup] = useState("");
  const profile = usePersonaQuery<HealthProfile>(
    "domains",
    "health.getProfile",
    { id: lookup },
    !!lookup,
  );
  return (
    <>
      <Panel title="健康授权与设置">
        <Text style={styles.muted}>
          健康作用域独立于普通记忆。授权 ID 必须匹配主机已配置的绑定；服务端决定读写权限。开启设备
          Health 不会自动授权此档案。
        </Text>
        <Input label="主机绑定的健康授权 ID" value={grantId} onChange={setGrantId} />
        <Button
          disabled={!grantId.trim() || !action.available("health.authorize")}
          onPress={() =>
            confirmRemove("明确授权健康档案读写", () =>
              action.act("health.authorize", { id: grantId, expectedVersion: 0 }),
            )
          }
        >
          授权健康档案读写
        </Button>
        <Feedback {...grants} />
        {(grants.data ?? []).map((g) => (
          <Card key={g.id}>
            <Text>
              {g.id} · {g.revoked ? "已撤销" : "有效"} · 版本 {g.version} ·{" "}
              {g.permissions.join("、")}
            </Text>
            <Button
              disabled={g.revoked || !action.available("health.revoke")}
              onPress={() =>
                confirmRemove("撤销健康授权", () =>
                  action.act("health.revoke", { id: g.id, expectedVersion: g.version }),
                )
              }
            >
              撤销健康授权
            </Button>
          </Card>
        ))}
        <Feedback {...action} />
      </Panel>
      <Panel title="健康记录">
        <Feedback {...summary} />
        {summary.data && (
          <Text>
            饮水 {summary.data.waterMl} ml · 蛋白质 {summary.data.proteinG} g · 训练{" "}
            {summary.data.workoutMinutes} 分钟 / {summary.data.workoutCount} 次
          </Text>
        )}
        <HealthForm
          title="记录饮水"
          operation="health.createIntake"
          schema={CreateIntakeSchema}
          fields={intakeFields}
          fixed={{ kind: "water", unit: "ml" }}
        />
        <HealthForm
          title="记录蛋白质"
          operation="health.createIntake"
          schema={CreateIntakeSchema}
          fields={intakeFields.map((f) => ({ ...f, label: `蛋白质${f.label}` }))}
          fixed={{ kind: "protein", unit: "g" }}
        />
        <Feedback {...intakes} />
        {(intakes.data ?? []).map((r) => (
          <Card key={r.id}>
            <Text>
              {r.kind} · {r.amount} {r.unit} · {r.at} · 版本 {r.version}
            </Text>
            <HealthForm
              title="保存摄入记录"
              operation="health.updateIntake"
              schema={UpdateIntakeSchema}
              fields={intakeFields}
              fixed={{ id: r.id, expectedVersion: r.version }}
              initial={{ amount: String(r.amount), at: r.at, note: r.note }}
            />
            <Button
              disabled={!action.available("health.removeIntake")}
              onPress={() =>
                confirmRemove("删除摄入记录", () =>
                  action.act("health.removeIntake", { id: r.id, expectedVersion: r.version }),
                )
              }
            >
              删除摄入记录
            </Button>
          </Card>
        ))}
        <HealthForm
          title="记录训练"
          operation="health.createWorkout"
          schema={CreateWorkoutSchema}
          fields={workoutFields}
        />
        <Feedback {...workouts} />
        {(workouts.data ?? []).map((r) => (
          <Card key={r.id}>
            <Text>
              {r.activity} · {r.durationMinutes} 分钟 · 版本 {r.version}
            </Text>
            <HealthForm
              title="保存训练记录"
              operation="health.updateWorkout"
              schema={UpdateWorkoutSchema}
              fields={workoutFields}
              fixed={{ id: r.id, expectedVersion: r.version }}
              initial={{
                activity: r.activity,
                durationMinutes: String(r.durationMinutes),
                at: r.at,
                note: r.note,
              }}
            />
            <Button
              disabled={!action.available("health.removeWorkout")}
              onPress={() =>
                confirmRemove("删除训练记录", () =>
                  action.act("health.removeWorkout", { id: r.id, expectedVersion: r.version }),
                )
              }
            >
              删除训练记录
            </Button>
          </Card>
        ))}
      </Panel>
      <Panel title="健康档案">
        <HealthForm
          title="创建健康档案"
          operation="health.createProfile"
          schema={CreateProfileSchema}
          fields={profileFields}
        />
        <Input label="健康档案 ID" value={profileId} onChange={setProfileId} />
        <Button disabled={!profileId.trim()} onPress={() => setLookup(profileId)}>
          读取健康档案
        </Button>
        <Feedback {...profile} />
        {profile.data && (
          <Card>
            <Text>
              {profile.data.id} · 版本 {profile.data.version}
            </Text>
            <HealthForm
              key={profile.data.id}
              title="保存健康档案"
              operation="health.updateProfile"
              schema={UpdateProfileSchema}
              fields={profileFields}
              fixed={{ id: profile.data.id, expectedVersion: profile.data.version }}
              initial={{
                birthYear: String(profile.data.birthYear),
                heightCm: String(profile.data.heightCm),
                note: profile.data.note,
              }}
            />
            <Button
              disabled={!action.available("health.removeProfile")}
              onPress={() =>
                confirmRemove("删除健康档案", () =>
                  action.act("health.removeProfile", {
                    id: profile.data!.id,
                    expectedVersion: profile.data!.version,
                  }),
                )
              }
            >
              删除健康档案
            </Button>
          </Card>
        )}
      </Panel>
    </>
  );
}
