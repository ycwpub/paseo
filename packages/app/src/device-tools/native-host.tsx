/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- Owner operations keep native confirmations in the foreground executor. */
import { useState } from "react";
import {
  NativeEnrollmentSchema,
  NativePairApprovalSchema,
  NativeHostCallSchema,
} from "@getpaseo/protocol/persona-rpc";
import { usePersona, usePersonaAction, usePersonaQuery } from "../personal-assistant/context";
import { OperationForm } from "../personal-assistant/operation-form";
import { requestKey } from "../personal-assistant/rpc";
import {
  Button,
  Card,
  Choices,
  Feedback,
  Input,
  Panel,
  Text,
  styles,
  confirmRemove,
} from "../personal-assistant/ui";
import { NativeSettings } from "./native-settings";
interface NativeDevice {
  deviceId: string;
  revision: number;
  registration: {
    name: string;
    platform: string;
    capabilities: string[];
    healthOptIn: boolean;
  } | null;
  advertisedCapabilities: string[];
  online: boolean;
  revoked: boolean;
}
interface NativeRequest {
  claim: {
    requestId: string;
    agentId: string;
    permissionId: string;
    deviceId: string;
    deadline: number;
    call: { tool: string; args: object };
  };
  state: string;
  confirmationId: string | null;
  receipt: { ok: boolean; error?: string; result?: unknown } | null;
}
export function NativeHost() {
  const { openAgent } = usePersona();
  const devices = usePersonaQuery<NativeDevice[]>("native-host", "devices");
  const pairs = usePersonaQuery<Array<{ pair_id: string; device_id: string; state: string }>>(
    "native-host",
    "pairs",
  );
  const action = usePersonaAction("native-host");
  const [pair, setPair] = useState<{ pairId: string; nonce: string }>();
  const [id, setId] = useState("");
  const [lookup, setLookup] = useState("");
  const request = usePersonaQuery<NativeRequest>("native-host", "get", { id: lookup }, !!lookup);
  const [agentId, setAgent] = useState("");
  const [permissionId, setPermission] = useState("");
  const [deviceId, setDevice] = useState("");
  const [tool, setTool] = useState("health.summary");
  const [days, setDays] = useState("7");
  const [requestId, setRequest] = useState(() => requestKey("native"));
  const call = NativeHostCallSchema.safeParse({
    tool,
    args: tool === "health.summary" ? { days: Number(days) } : {},
  });
  const device = devices.data?.find((d) => d.deviceId === deviceId);
  return (
    <>
      <NativeSettings />
      <Panel title="原生设备配对">
        <OperationForm
          module="native-host"
          operation="enroll"
          title="创建设备配对"
          schema={NativeEnrollmentSchema}
          fields={[
            { key: "name", label: "配对设备名称" },
            {
              key: "platform",
              label: "配对设备平台",
              choices: [
                ["ios", "iOS"],
                ["macos", "macOS"],
                ["android", "Android"],
                ["harmonyos", "HarmonyOS"],
              ],
            },
          ]}
          initial={{ platform: "ios" }}
          fixed={{ role: "device" }}
          onSuccess={(value) => setPair(value as { pairId: string; nonce: string })}
        />
        {pair && (
          <Card>
            <Text>配对 ID：{pair.pairId}</Text>
            <Text>一次性配对证明：{pair.nonce}</Text>
            <Text>仅用于设备配对；不是 Agent 工具执行批准。</Text>
            <Button
              disabled={!action.available("approve")}
              onPress={() =>
                confirmRemove("允许此设备配对", () =>
                  action.act(
                    "approve",
                    NativePairApprovalSchema.parse({ ...pair, role: "device", allow: true }),
                    () => setPair(undefined),
                  ),
                )
              }
            >
              允许设备配对
            </Button>
            <Button
              disabled={!action.available("approve")}
              onPress={() =>
                action.act("approve", { ...pair, role: "device", allow: false }, () =>
                  setPair(undefined),
                )
              }
            >
              拒绝设备配对
            </Button>
          </Card>
        )}
        <Feedback {...pairs} />
        {(pairs.data ?? []).map((p) => (
          <Text key={p.pair_id}>
            {p.pair_id} · {p.device_id} · {p.state}
          </Text>
        ))}
        <Feedback {...devices} />
        {(devices.data ?? []).map((d) => (
          <NativeCapabilities key={d.deviceId} device={d} />
        ))}
      </Panel>
      <Panel title="原生请求与执行确认">
        <Text style={styles.muted}>
          只引用原 Agent 的已批准权限
          ID。写入仍须在原生设备前台确认；此处不领取、不批准、不伪造回执。
        </Text>
        <Input label="原生请求 Agent ID" value={agentId} onChange={setAgent} />
        <Input label="原生请求原权限 ID" value={permissionId} onChange={setPermission} />
        <Choices
          label="原生目标设备"
          value={deviceId}
          values={(devices.data ?? [])
            .filter((d) => !d.revoked && d.online)
            .map((d) => [d.deviceId, d.registration?.name ?? d.deviceId])}
          onChange={setDevice}
        />
        <Choices
          label="原生读取工具"
          value={tool}
          values={[
            ["health.summary", "Health 摘要"],
            ["alarms.list", "闹钟列表"],
            ["shortcuts.list", "快捷指令列表"],
          ]}
          onChange={setTool}
        />
        {tool === "health.summary" && (
          <Input label="Health 摘要天数" value={days} onChange={setDays} />
        )}
        <Button
          disabled={
            !agentId.trim() ||
            !permissionId.trim() ||
            !call.success ||
            !device?.registration?.capabilities.includes(tool) ||
            !action.available("enqueue")
          }
          onPress={() =>
            action.act(
              "enqueue",
              {
                requestId,
                agentId,
                permissionId,
                deviceId,
                deadline: Date.now() + 60000,
                call: call.success ? call.data : undefined,
              },
              () => {
                setLookup(requestId);
                setRequest(requestKey("native"));
              },
            )
          }
        >
          提交原生读取请求
        </Button>
        <Input label="原生请求 ID" value={id} onChange={setId} />
        <Button disabled={!id.trim()} onPress={() => setLookup(id)}>
          查询原生请求
        </Button>
        <Feedback {...request} />
        {request.data && (
          <Card>
            <Text>
              {request.data.claim.call.tool} · {request.data.state} ·{" "}
              {request.data.confirmationId ? "待设备前台确认" : "无前台确认"}
            </Text>
            <Text>
              设备 {request.data.claim.deviceId} · 截止{" "}
              {new Date(request.data.claim.deadline).toLocaleString()}
            </Text>
            <Button onPress={() => openAgent(request.data!.claim.agentId)}>
              查看原生请求的原 Agent 权限
            </Button>
            <Button
              disabled={!action.available("cancel")}
              onPress={() => action.act("cancel", { id: request.data!.claim.requestId })}
            >
              取消原生请求
            </Button>
            {request.data.receipt && (
              <Text>
                回执：{request.data.receipt.ok ? "执行器报告成功" : "执行器报告失败"}{" "}
                {request.data.receipt.error}
              </Text>
            )}
          </Card>
        )}
        <Feedback {...action} />
      </Panel>
    </>
  );
}
function NativeCapabilities({ device: d }: { device: NativeDevice }) {
  const action = usePersonaAction("native-host");
  const [selected, setSelected] = useState(d.registration?.capabilities ?? []);
  const [healthOptIn, setHealth] = useState(d.registration?.healthOptIn ?? false);
  return (
    <Card>
      <Text>
        {d.registration?.name ?? d.deviceId} · {d.online ? "在线" : "离线"} · 修订 {d.revision} ·{" "}
        {d.revoked ? "已撤销" : "已登记"}
      </Text>
      {d.advertisedCapabilities.map((c) => (
        <Button
          key={c}
          disabled={d.revoked}
          onPress={() => setSelected((s) => (s.includes(c) ? s.filter((v) => v !== c) : [...s, c]))}
        >
          {selected.includes(c) ? "已启用" : "未启用"} {c}
        </Button>
      ))}
      <Choices
        label={`设备 Health 授权：${d.deviceId}`}
        value={String(healthOptIn)}
        values={[
          ["false", "关闭设备 Health"],
          ["true", "开启设备 Health"],
        ]}
        onChange={(v) => setHealth(v === "true")}
      />
      <Button
        disabled={d.revoked || !d.registration || !action.available("setCapabilities")}
        onPress={() =>
          confirmRemove("修改设备能力与独立 Health 授权", () =>
            action.act("setCapabilities", {
              deviceId: d.deviceId,
              revision: d.revision,
              capabilities: selected,
              healthOptIn,
            }),
          )
        }
      >
        保存设备能力
      </Button>
      <Button
        disabled={d.revoked || !action.available("revoke")}
        onPress={() =>
          confirmRemove("撤销原生设备", () => action.act("revoke", { deviceId: d.deviceId }))
        }
      >
        撤销原生设备
      </Button>
      <Feedback {...action} />
    </Card>
  );
}
