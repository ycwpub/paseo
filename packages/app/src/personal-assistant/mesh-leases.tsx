/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- Fenced lease and transport controls bind explicit owner intents. */
import { useState } from "react";
import {
  MeshReservationRequestSchema,
  MeshHistoryQuerySchema,
  type MeshHistoryItem,
} from "@getpaseo/protocol/execution-mesh";
import { usePersona, usePersonaAction, usePersonaQuery } from "./context";
import { OperationForm } from "./operation-form";
import { Button, Card, Choices, Feedback, Input, Panel, Row, Text } from "./ui";
interface Lease {
  id: string;
  taskId?: string;
  fence: number;
  expiresAt: number;
  nodeId?: string;
}
export function MeshLeaseControls() {
  const action = usePersonaAction("execution-mesh");
  const [lease, setLease] = useState<Lease>();
  const [released, setReleased] = useState(false);
  const [ttl, setTtl] = useState("30000");
  const [lookup, setLookup] = useState("");
  const [fence, setFence] = useState("");
  const [identity, setIdentity] = useState<{ id: string; fence: number }>();
  const validation = usePersonaQuery<Lease>(
    "execution-mesh",
    "validateLease",
    identity ?? {},
    !!identity,
  );
  const validTtl = Number.isSafeInteger(Number(ttl)) && Number(ttl) >= 100 && Number(ttl) <= 300000;
  const active = lease ?? validation.data;
  return (
    <Panel title="执行租约">
      <OperationForm
        module="execution-mesh"
        operation="reserve"
        title="分配执行租约"
        schema={MeshReservationRequestSchema.omit({ principal: true })}
        initial={{ cost: "0", ttlMs: "30000", capabilities: "" }}
        fields={[
          { key: "taskId", label: "租约任务 ID" },
          { key: "pool", label: "租约资源池" },
          { key: "capabilities", label: "所需能力（逗号分隔）", kind: "list" },
          { key: "cost", label: "租约成本", kind: "number" },
          { key: "ttlMs", label: "租约有效期（毫秒）", kind: "number" },
        ]}
        onSuccess={(value) => {
          setLease(value as Lease);
          setReleased(false);
        }}
      />
      <Input label="已有租约 ID" value={lookup} onChange={setLookup} />
      <Input label="已有租约 Fence" value={fence} onChange={setFence} />
      <Button
        disabled={!lookup || !Number.isSafeInteger(Number(fence)) || Number(fence) <= 0}
        onPress={() => {
          setLease(undefined);
          setReleased(false);
          setIdentity({ id: lookup, fence: Number(fence) });
        }}
      >
        核验已有租约
      </Button>
      <Feedback {...validation} />
      {active && !released && (
        <Card>
          <Text>
            {active.id} · fence {active.fence} · 截止 {new Date(active.expiresAt).toLocaleString()}
          </Text>
          <Input label="续租有效期（毫秒）" value={ttl} onChange={setTtl} />
          <Row>
            <Button
              disabled={!validTtl || !action.available("renew")}
              onPress={() =>
                action.act<Lease>(
                  "renew",
                  { id: active.id, fence: active.fence, ttlMs: Number(ttl) },
                  setLease,
                )
              }
            >
              续期租约
            </Button>
            <Button
              disabled={!action.available("release")}
              onPress={() =>
                action.act("release", { id: active.id, fence: active.fence }, () =>
                  setReleased(true),
                )
              }
            >
              释放租约
            </Button>
          </Row>
        </Card>
      )}
      {released && <Text>租约已释放</Text>}
      <MeshHistory lease={released ? undefined : active} />
      <Feedback {...action} />
    </Panel>
  );
}
function MeshHistory({ lease }: { lease?: Lease }) {
  const { capabilities, openAgent } = usePersona();
  const [mode, setMode] = useState("nativeHistory");
  const [adapter, setAdapter] = useState("");
  const [session, setSession] = useState("");
  const [since, setSince] = useState("0");
  const [until, setUntil] = useState(() => String(Date.now()));
  const [window, setWindow] = useState<{
    adapter: string;
    sessionId: string;
    query: { since: number; until: number; limit: number };
  }>();
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const [index, setIndex] = useState(0);
  const enabled =
    mode === "nativeHistory"
      ? capabilities.nativeHistory === true
      : !!lease && capabilities.meshExecution === true;
  const data = usePersonaQuery<{ items: MeshHistoryItem[]; cursor?: string }>(
    "execution-mesh",
    mode,
    {
      ...window,
      ...(mode === "history" ? { leaseId: lease?.id, fence: lease?.fence } : {}),
      query: { ...window?.query, ...(cursors[index] ? { cursor: cursors[index] } : {}) },
    },
    !!window && enabled,
  );
  const valid =
    MeshHistoryQuerySchema.safeParse({ since: Number(since), until: Number(until), limit: 100 })
      .success &&
    !!adapter &&
    !!session;
  return (
    <Panel title="原始会话完整历史">
      <Choices
        label="历史来源"
        value={mode}
        values={[
          ["nativeHistory", "原始执行器"],
          ["history", "租约执行器"],
        ]}
        onChange={(v) => {
          setMode(v);
          setWindow(undefined);
          setCursors([undefined]);
          setIndex(0);
        }}
      />
      <Input label="历史执行器 ID" value={adapter} onChange={setAdapter} />
      <Input label="历史会话 ID" value={session} onChange={setSession} />
      <Input label="历史起点（毫秒时间戳）" value={since} onChange={setSince} />
      <Input label="历史终点（毫秒时间戳）" value={until} onChange={setUntil} />
      <Button
        disabled={!enabled || !valid}
        onPress={() => {
          setCursors([undefined]);
          setIndex(0);
          setWindow({
            adapter,
            sessionId: session,
            query: { since: Number(since), until: Number(until), limit: 100 },
          });
        }}
      >
        读取原始历史
      </Button>
      {!enabled && <Text>主机未绑定所选历史源；不会创建新 Agent 或审批。</Text>}
      <Feedback {...data} />
      {(data.data?.items ?? []).map((item) => (
        <Card key={item.id}>
          <Text>{item.text}</Text>
          <Text>{new Date(item.at).toLocaleString()}</Text>
          <Button onPress={() => openAgent(item.sessionId)}>打开原 Agent 会话</Button>
        </Card>
      ))}
      <Row>
        <Button disabled={index === 0 || data.loading} onPress={() => setIndex(index - 1)}>
          上一页历史
        </Button>
        <Text>第 {index + 1} 页</Text>
        <Button
          disabled={!data.data?.cursor || data.loading}
          onPress={() => {
            setCursors((v) => [...v.slice(0, index + 1), data.data!.cursor]);
            setIndex(index + 1);
          }}
        >
          下一页历史
        </Button>
      </Row>
    </Panel>
  );
}
export function MeshContinuationControls() {
  const action = usePersonaAction("execution-mesh");
  const [connectionId, setConnection] = useState("");
  const [nodeId, setNode] = useState("");
  const [sessionId, setSession] = useState("");
  const [pin, setPin] = useState("");
  const [cursor, setCursor] = useState("0");
  const [binding, setBinding] = useState<string>();
  const [status, setStatus] = useState("");
  const state = usePersonaQuery<{ state: string }>(
    "execution-mesh",
    "connection.state",
    { connectionId: binding },
    !!binding,
  );
  return (
    <Panel title="已认证会话续接">
      <Input label="续接连接 ID" value={connectionId} onChange={setConnection} />
      <Input label="续接节点 ID" value={nodeId} onChange={setNode} />
      <Input label="续接会话 ID" value={sessionId} onChange={setSession} />
      <Input label="续接证书 Pin" value={pin} onChange={setPin} />
      <Button
        disabled={
          !!binding ||
          !connectionId ||
          !nodeId ||
          !sessionId ||
          !/^sha256:[a-f0-9]{64}$/.test(pin) ||
          !action.available("connection.open")
        }
        onPress={() =>
          action.act<{ state: string }>(
            "connection.open",
            { connectionId, nodeId, sessionId, pin },
            (r) => {
              setBinding(connectionId);
              setStatus(r.state);
            },
          )
        }
      >
        建立已认证连接
      </Button>
      {binding && (
        <>
          <Text>
            {binding} · {state.data?.state ?? status}
          </Text>
          <Input label="最后已确认游标" value={cursor} onChange={setCursor} />
          <Button
            disabled={
              !Number.isSafeInteger(Number(cursor)) ||
              Number(cursor) < 0 ||
              !action.available("connection.lost")
            }
            onPress={() =>
              action.act<{ state: string }>(
                "connection.lost",
                { connectionId: binding, cursor: Number(cursor) },
                (r) => setStatus(r.state),
              )
            }
          >
            标记连接丢失
          </Button>
          <Button
            disabled={!action.available("connection.recover")}
            onPress={() =>
              action.act<{ state: string }>("connection.recover", { connectionId: binding }, (r) =>
                setStatus(r.state),
              )
            }
          >
            恢复原会话连接
          </Button>
          <Button
            disabled={!action.available("connection.close")}
            onPress={() =>
              action.act("connection.close", { connectionId: binding }, () => {
                setBinding(undefined);
                setStatus("closed");
              })
            }
          >
            关闭续接连接
          </Button>
        </>
      )}
      <Text>使用现有认证传输、原始会话和游标；此页不代发审批。</Text>
      <Feedback {...state} />
      <Feedback {...action} />
    </Panel>
  );
}
