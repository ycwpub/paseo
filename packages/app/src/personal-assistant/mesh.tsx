/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Structured forms use non-memoized controls and entity-specific actions. */
import { useState } from "react";
import type { MeshNode } from "@getpaseo/protocol/execution-mesh";
import { usePersona, usePersonaAction, usePersonaQuery } from "./context";
import { MeshLeaseControls, MeshContinuationControls } from "./mesh-leases";
import {
  Button,
  Card,
  Choices,
  Feedback,
  Input,
  Panel,
  Row,
  Text,
  styles,
  confirmRemove,
} from "./ui";
interface PackageLedger {
  nodeId: string;
  packageId: string;
  version: string;
  digest: string;
  leaseId: string;
  fence: number;
  state: string;
}
function PackageNodePanel() {
  const { capabilities } = usePersona();
  const action = usePersonaAction("execution-mesh");
  const [nodeId, setNodeId] = useState("");
  const [packageId, setPackageId] = useState("");
  const [version, setVersion] = useState("");
  const [digest, setDigest] = useState("");
  const [platform, setPlatform] = useState("darwin");
  const [arch, setArch] = useState("arm64");
  const [showPackages, setShowPackages] = useState(false);
  const packages = usePersonaQuery<PackageLedger[]>(
    "execution-mesh",
    "package.list",
    { nodeId },
    showPackages && !!nodeId,
  );
  const valid =
    nodeId.trim() &&
    packageId.trim() &&
    /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version) &&
    /^sha256:[a-f0-9]{64}$/.test(digest);
  return (
    <Panel title="包节点部署与升级">
      <Text style={styles.muted}>
        服务端 PackageNodeCoordinator 已实现包身份/围栏/安装/停止/对账/升级账本
        （activate/stop/upgradeVerified/list）；只读账本 package.list 已接线，「浏览节点包账本」
        读取真实数据。部署/升级/停用仍为平台验收（U），此 UI 不冒充真实引擎安装。
      </Text>
      <Input label="包节点 ID" value={nodeId} onChange={setNodeId} />
      <Input label="包 ID" value={packageId} onChange={setPackageId} />
      <Input label="目标版本" value={version} onChange={setVersion} />
      <Input label="目标摘要（sha256:…）" value={digest} onChange={setDigest} />
      <Choices
        label="目标平台"
        value={platform}
        values={[
          ["darwin", "macOS"],
          ["linux", "Linux"],
          ["win32", "Windows"],
        ]}
        onChange={setPlatform}
      />
      <Choices
        label="目标架构"
        value={arch}
        values={[
          ["arm64", "arm64"],
          ["x64", "x64"],
        ]}
        onChange={setArch}
      />
      <Row>
        <Button disabled={!valid || capabilities.meshExecution !== true}>部署/升级包</Button>
        <Button disabled={!nodeId.trim()}>停止并停用包</Button>
        <Button disabled={!nodeId.trim()} onPress={() => setShowPackages(true)}>
          浏览节点包账本
        </Button>
      </Row>
      <Feedback {...packages} />
      {(packages.data ?? []).map((pkg) => (
        <Card key={`${pkg.nodeId}/${pkg.packageId}`}>
          <Text style={styles.text}>
            {pkg.packageId} · {pkg.version} · {pkg.state}
          </Text>
          <Text style={styles.muted}>
            {pkg.digest} · 租约 {pkg.leaseId} · 围栏 {pkg.fence}
          </Text>
        </Card>
      ))}
      {capabilities.meshExecution !== true && (
        <Text style={styles.muted}>主机未提供包节点协调器或升级端口绑定。</Text>
      )}
      <Feedback {...action} />
    </Panel>
  );
}
export function Mesh() {
  const nodes = usePersonaQuery<MeshNode[]>("execution-mesh", "nodes");
  const action = usePersonaAction("execution-mesh");
  const [id, setId] = useState("");
  const [pin, setPin] = useState("");
  const [pool, setPool] = useState("");
  const [version, setVersion] = useState("");
  const [platform, setPlatform] = useState("linux");
  const [arch, setArch] = useState("x64");
  const [capacity, setCapacity] = useState("1");
  const [quota, setQuota] = useState("100");
  const validCapacity =
    !!capacity.trim() && Number.isSafeInteger(Number(capacity)) && Number(capacity) > 0;
  const validQuota = !!quota.trim() && Number.isFinite(Number(quota)) && Number(quota) > 0;
  const [selected, setSelected] = useState<string[]>([]);
  return (
    <Panel title="运行资源与池">
      <Text style={styles.muted}>
        节点与资源池注册只保存元数据，不创建计算进程。源 RPC 没有池列表或版本升级接口；
        租约操作独立可用，原生历史与续接需主机绑定现有执行器。
      </Text>
      <Input label="节点 ID" value={id} onChange={setId} />
      <Input label="节点证书 Pin（sha256:…）" value={pin} onChange={setPin} />
      <Input label="资源池 ID" value={pool} onChange={setPool} />
      <Input label="节点版本" value={version} onChange={setVersion} />
      <Choices
        label="节点平台"
        value={platform}
        values={[
          ["linux", "Linux"],
          ["darwin", "macOS"],
          ["win32", "Windows"],
        ]}
        onChange={setPlatform}
      />
      <Choices
        label="节点架构"
        value={arch}
        values={[
          ["x64", "x64"],
          ["arm64", "arm64"],
        ]}
        onChange={setArch}
      />
      <Input label="并发容量" value={capacity} onChange={setCapacity} />
      <Input label="资源额度" value={quota} onChange={setQuota} />
      <Button
        disabled={
          !id.trim() ||
          !pool.trim() ||
          !version.trim() ||
          !validCapacity ||
          !validQuota ||
          !/^sha256:[a-f0-9]{64}$/.test(pin) ||
          !action.available("registerNode")
        }
        onPress={() =>
          action.act("registerNode", {
            id,
            pin,
            pool,
            platform,
            arch,
            capacity: Number(capacity),
            quota: Number(quota),
            version,
            capabilities: [],
            heartbeatAt: Date.now(),
            revoked: false,
          })
        }
      >
        注册节点元数据
      </Button>
      <Feedback {...nodes} />
      {(nodes.data ?? []).map((n) => (
        <Card key={n.id}>
          <Text style={styles.text}>
            {n.id} · {n.platform}/{n.arch} · {n.version} · {n.revoked ? "已撤销" : "可用"}
          </Text>
          <Text style={styles.muted}>
            池 {n.pool} · 容量 {n.capacity} · 额度 {n.quota} · 心跳{" "}
            {new Date(n.heartbeatAt).toLocaleString()}
          </Text>
          <Row>
            <Button
              disabled={n.revoked}
              onPress={() =>
                setSelected((ids) =>
                  ids.includes(n.id) ? ids.filter((nodeId) => nodeId !== n.id) : [...ids, n.id],
                )
              }
            >
              {selected.includes(n.id) ? "取消池成员" : "选作池成员"}
            </Button>
            <Button
              disabled={n.revoked || !action.available("heartbeat")}
              onPress={() => action.act("heartbeat", { id: n.id, pin: n.pin })}
            >
              更新元数据心跳
            </Button>
            <Button
              disabled={n.revoked || !action.available("revokeNode")}
              onPress={() =>
                confirmRemove("撤销运行节点", () => action.act("revokeNode", { id: n.id }))
              }
            >
              撤销节点
            </Button>
          </Row>
        </Card>
      ))}
      <Button
        disabled={
          !pool.trim() ||
          !selected.length ||
          !validCapacity ||
          !validQuota ||
          !action.available("registerPool")
        }
        onPress={() =>
          action.act("registerPool", {
            id: pool,
            nodeIds: selected,
            concurrency: Number(capacity),
            quota: Number(quota),
          })
        }
      >
        保存资源池成员
      </Button>
      <Text style={styles.muted}>所选节点必须属于同一池；服务端核验节点归属。</Text>
      <MeshLeaseControls />
      <MeshContinuationControls />
      <PackageNodePanel />
      <Feedback {...action} />
    </Panel>
  );
}
