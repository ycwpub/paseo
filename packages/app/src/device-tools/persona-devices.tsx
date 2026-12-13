/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Structured forms use non-memoized controls and entity-specific actions. */
import { useState } from "react";
import { NativeHost } from "./native-host";
import type { DeviceToolRequest, DeviceToolReceipt } from "@getpaseo/protocol/device-tools";
import { usePersona, usePersonaAction, usePersonaQuery } from "@/personal-assistant/context";
import {
  Button,
  Card,
  Feedback,
  Input,
  Panel,
  Row,
  Text,
  styles,
  confirmRemove,
} from "@/personal-assistant/ui";
interface Device {
  deviceId: string;
  name: string;
  platform: string;
  capabilities: string[];
  advertisedCapabilities: string[];
  primary: boolean;
  online: boolean;
  revoked: boolean;
  revision: number;
}
interface RequestView extends DeviceToolRequest {
  result: DeviceToolReceipt | null;
}
export function PersonaDevices() {
  const { openAgent } = usePersona();
  const devices = usePersonaQuery<Device[]>("device-tools", "devices");
  const action = usePersonaAction("device-tools");
  const [id, setId] = useState("");
  const [lookup, setLookup] = useState("");
  const query = usePersonaQuery<RequestView>("device-tools", "get", { id: lookup }, !!lookup);
  const request = query.data;
  return (
    <>
      <NativeHost />
      <Panel title="设备与原生桥接">
        <Text style={styles.muted}>
          原设备工具请求保留在下方；新原生宿主配对和能力设置位于上方。领取、执行确认和回执属于设备身份，不由此页面操作。
        </Text>
        <Feedback {...devices} />
        {(devices.data ?? []).map((d) => (
          <Card key={d.deviceId}>
            <Text style={styles.text}>
              {d.name} · {d.platform} · {d.online ? "在线" : "离线"}
              {d.primary ? " · 主设备" : ""}
              {d.revoked ? " · 已撤销" : ""}
            </Text>
            <Text style={styles.muted}>
              能力：{d.capabilities.join("、") || "无"} · 注册修订 {d.revision}
            </Text>
            <Row>
              <Button
                disabled={d.revoked || !action.available("setPrimary")}
                onPress={() => action.act("setPrimary", { deviceId: d.deviceId })}
              >
                设为主设备
              </Button>
              <Button
                disabled={d.revoked || !action.available("revoke")}
                onPress={() =>
                  confirmRemove("撤销设备", () => action.act("revoke", { deviceId: d.deviceId }))
                }
              >
                撤销设备
              </Button>
            </Row>
          </Card>
        ))}
        <Button
          disabled={!action.available("setPrimary")}
          onPress={() => action.act("setPrimary", { deviceId: null })}
        >
          清除主设备
        </Button>
        <Feedback {...action} />
      </Panel>
      <Panel title="设备队列与确认">
        <Input label="设备请求 ID" value={id} onChange={setId} />
        <Button disabled={!id.trim()} onPress={() => setLookup(id)}>
          查询设备请求
        </Button>
        <Feedback {...query} />
        {request && (
          <Card>
            <Text style={styles.text}>
              {request.call.tool} · {request.state} · 修订 {request.revision}
            </Text>
            <Text style={styles.muted}>
              设备 {request.deviceId} · 截止 {new Date(request.deadline).toLocaleString()} · 原权限{" "}
              {request.permissionId}
            </Text>
            {request.reason && <Text style={styles.error}>{request.reason}</Text>}
            <Button onPress={() => openAgent(request.agentId)}>查看原 Agent 权限请求</Button>
            <Row>
              <Button disabled>批准设备执行</Button>
              <Button disabled>修改设备请求</Button>
              <Button
                disabled={!action.available("cancel")}
                onPress={() => action.act("cancel", { id: request.requestId })}
              >
                取消设备请求
              </Button>
            </Row>
          </Card>
        )}
        <Text style={styles.muted}>
          确认与修改依赖原生桥接。设备队列列表未提供
          RPC，目前只可查询指定请求；下一条确认需要设备身份，不由此页面领取。
        </Text>
      </Panel>
    </>
  );
}
