/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- Controls bind signed previews and manifest methods to explicit user actions. */
import { useEffect, useRef, useState } from "react";
import {
  ExtensionManifestSchema,
  PersonaViewSchema,
  PersonaViewActionResultSchema,
  PersonaUIParamsSchema,
  type ExtensionManifest,
  type PersonaViewAction,
  type PersonaViewView,
} from "@getpaseo/protocol/extension-compatibility";
import { usePersona, usePersonaAction, usePersonaQuery } from "./context";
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
import { requestKey, type Capabilities } from "./rpc";
import { ExtensionView, openViewUrl } from "./extension-view";
interface Installed {
  id: string;
  version: string;
  digest: string;
  manifest: string;
  path: string;
  revision: number;
}
interface Preview {
  id: string;
  packageId: string;
  manifest: ExtensionManifest;
  keyId: string;
  keyFingerprint: string;
  artifactDigest: string;
  catalogDigest: string;
  expires: number;
  dependencies: Record<string, string>;
}
interface RetainedVersion {
  id: string;
  version: string;
  digest: string;
  manifest: string;
  path: string;
}
interface Catalog {
  installed: Installed[];
  retained: Record<string, RetainedVersion[]>;
}
export function Extensions() {
  const { capabilities } = usePersona();
  const [lookup, setLookup] = useState("");
  return (
    <>
      <SignatureMarketPanel capabilities={capabilities} lookup={lookup} setLookup={setLookup} />
      <InstalledCatalogPanel capabilities={capabilities} lookup={lookup} />
      {capabilities.extensionExecution !== true && (
        <Panel title="扩展兼容运行时">
          <Text style={styles.muted}>主机缺少已授权扩展执行器。</Text>
          <Button disabled>启动扩展</Button>
          <Button disabled>调用扩展工具</Button>
          <Button disabled>停止扩展</Button>
        </Panel>
      )}
    </>
  );
}
function SignatureMarketPanel({
  capabilities,
  lookup,
  setLookup,
}: {
  capabilities: Capabilities;
  lookup: string;
  setLookup: (value: string) => void;
}) {
  const action = usePersonaAction("extension-compatibility");
  const [packageId, setPackageId] = useState("");
  const [catalogBase64, setCatalog] = useState("");
  const [signatureBase64, setSignature] = useState("");
  const [keyId, setKey] = useState("");
  const [previews, setPreviews] = useState<Preview[]>([]);
  const [now, setNow] = useState<number>(() => Date.now());
  const [version, setVersion] = useState("");
  const installed = usePersonaQuery<Installed | null>(
    "extension-compatibility",
    "installed",
    { packageId: lookup },
    !!lookup && capabilities.extensionMarket === true,
  );
  const valid =
    !!packageId.trim() && !!catalogBase64.trim() && !!signatureBase64.trim() && !!keyId.trim();
  const input = { packageId, catalogBase64, signatureBase64, keyId };
  const clear = () => setPreviews([]);
  useEffect(() => {
    setNow(Date.now());
  }, [previews]);
  return (
    <Panel title="签名扩展市场">
      <Text style={styles.muted}>
        目录由主机可信密钥验证；安装不会自动启动。服务端已接线全市场已安装包与保留版本枚举
        （listInstalled / retainedVersions / listCatalog），下方「已安装与保留版本浏览」
        直接读取真实账本。
      </Text>
      {capabilities.extensionMarket !== true && (
        <Text style={styles.muted}>主机缺少可信扩展市场绑定。</Text>
      )}
      <Input
        label="软件包 ID"
        value={packageId}
        onChange={(v) => {
          setPackageId(v);
          clear();
        }}
      />
      <Input
        label="签名目录（Base64）"
        value={catalogBase64}
        multiline
        onChange={(v) => {
          setCatalog(v);
          clear();
        }}
      />
      <Input
        label="目录签名（Base64）"
        value={signatureBase64}
        onChange={(v) => {
          setSignature(v);
          clear();
        }}
      />
      <Input
        label="可信密钥 ID"
        value={keyId}
        onChange={(v) => {
          setKey(v);
          clear();
        }}
      />
      <Row>
        <Button
          disabled={!valid || !action.available("preview")}
          onPress={() => action.act<Preview>("preview", input, (p) => setPreviews([p]))}
        >
          验证签名并预览
        </Button>
        <Button
          disabled={!valid || !action.available("previewPlan")}
          onPress={() => action.act<Preview[]>("previewPlan", input, setPreviews)}
        >
          预览依赖安装计划
        </Button>
        <Button
          disabled={!packageId.trim() || capabilities.extensionMarket !== true}
          onPress={() => setLookup(packageId)}
        >
          查询已安装版本
        </Button>
      </Row>
      {previews.map((p) => (
        <Card key={p.id}>
          <Text>
            {p.packageId} · {p.manifest.version} · 截止 {new Date(p.expires).toLocaleString()}
          </Text>
          <Text>
            密钥 {p.keyId} · {p.keyFingerprint}
          </Text>
          <Text>
            目录 {p.catalogDigest} · 文件 {p.artifactDigest}
          </Text>
          <Text>
            依赖：
            {Object.entries(p.dependencies)
              .map(([id, v]) => `${id}@${v}`)
              .join("、") || "无"}
          </Text>
          <Text>执行命令：{p.manifest.command.join(" ")}</Text>
          <Button
            disabled={previews.length !== 1 || p.expires <= now || !action.available("commit")}
            onPress={() =>
              confirmRemove("安装已验证扩展", () =>
                action.act("commit", { previewId: p.id }, () => {
                  setLookup(p.packageId);
                  clear();
                }),
              )
            }
          >
            安装此预览
          </Button>
        </Card>
      ))}
      {previews.length > 1 && (
        <Button
          disabled={previews.some((p) => p.expires <= now) || !action.available("commitPlan")}
          onPress={() =>
            confirmRemove("安装依赖计划", () =>
              action.act("commitPlan", { previewIds: previews.map((p) => p.id) }, () => {
                setLookup(packageId);
                clear();
              }),
            )
          }
        >
          安装整个依赖计划
        </Button>
      )}
      <Feedback {...installed} />
      {installed.data && (
        <Card>
          <Text>
            {installed.data.id} · {installed.data.version} · 修订 {installed.data.revision}
          </Text>
          <Text>{installed.data.digest}</Text>
          <Input label="回滚至保留版本" value={version} onChange={setVersion} />
          <Button
            disabled={
              !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version) || !action.available("rollback")
            }
            onPress={() =>
              confirmRemove("回滚扩展版本", () =>
                action.act("rollback", { packageId: installed.data!.id, version }),
              )
            }
          >
            回滚保留版本
          </Button>
          <ExtensionRunner key={installed.data.id} installed={installed.data} />
        </Card>
      )}
      {!!lookup && installed.data === null && <Text>此软件包未安装</Text>}
      <Feedback {...action} />
    </Panel>
  );
}
function InstalledCatalogPanel({
  capabilities,
  lookup,
}: {
  capabilities: Capabilities;
  lookup: string;
}) {
  const [showAllInstalled, setShowAllInstalled] = useState(false);
  const [showCatalog, setShowCatalog] = useState(false);
  const [showRetained, setShowRetained] = useState(false);
  const allInstalled = usePersonaQuery<Installed[]>(
    "extension-compatibility",
    "listInstalled",
    {},
    showAllInstalled && capabilities.extensionMarket === true,
  );
  const catalog = usePersonaQuery<Catalog>(
    "extension-compatibility",
    "listCatalog",
    {},
    showCatalog && capabilities.extensionMarket === true,
  );
  const retained = usePersonaQuery<RetainedVersion[]>(
    "extension-compatibility",
    "retainedVersions",
    { packageId: lookup },
    showRetained && !!lookup && capabilities.extensionMarket === true,
  );
  return (
    <Panel title="已安装与保留版本浏览">
      <Text style={styles.muted}>
        服务端 ExtensionMarket 已接线 listInstalled / retainedVersions /
        listCatalog；下方读取真实账本。单个包的「按软件包 ID 查询已安装版本」仍可用。
      </Text>
      <Row>
        <Button
          disabled={capabilities.extensionMarket !== true}
          onPress={() => setShowAllInstalled(true)}
        >
          浏览全部已安装包
        </Button>
        <Button
          disabled={!lookup || capabilities.extensionMarket !== true}
          onPress={() => setShowRetained(true)}
        >
          浏览某包保留版本列表
        </Button>
        <Button
          disabled={capabilities.extensionMarket !== true}
          onPress={() => setShowCatalog(true)}
        >
          浏览市场目录
        </Button>
      </Row>
      <Feedback {...allInstalled} />
      {(allInstalled.data ?? []).map((item) => (
        <Card key={`${item.id}@${item.version}`}>
          <Text>
            {item.id} · {item.version} · 修订 {item.revision}
          </Text>
          <Text>{item.digest}</Text>
        </Card>
      ))}
      <Feedback {...catalog} />
      {catalog.data && (
        <Text>
          目录含 {catalog.data.installed.length} 个已安装包、{" "}
          {Object.keys(catalog.data.retained).length} 个保留版本组。
        </Text>
      )}
      <Feedback {...retained} />
      {(retained.data ?? []).map((item) => (
        <Card key={`${item.id}@${item.version}`}>
          <Text>
            {item.id} · {item.version}
          </Text>
          <Text>{item.digest}</Text>
        </Card>
      ))}
    </Panel>
  );
}
function ExtensionRunner({ installed }: { installed: Installed }) {
  const { client } = usePersona();
  const action = usePersonaAction("extension-compatibility");
  const [runId] = useState(() => requestKey("extension"));
  const pendingStart = useRef<Promise<boolean> | undefined>(undefined);
  const attemptedStart = useRef(false);
  const stopped = useRef(false);
  useEffect(
    () => () => {
      if (!attemptedStart.current || stopped.current) return;
      // The UI owns this run, including startup responses that arrive after navigation.
      void Promise.resolve(pendingStart.current)
        .then(() =>
          client.personaMutate(
            "extension-compatibility",
            "stop",
            { runId },
            { requestId: requestKey("stop"), timeout: 20000 },
          ),
        )
        .catch(() => {});
    },
    [client, runId],
  );
  const [running, setRunning] = useState(false);
  const [contribution, setContribution] = useState("");
  const [state, setState] = useState("");
  const [view, setView] = useState<PersonaViewView>();
  const [toast, setToast] = useState("");
  const [url, setUrl] = useState("");
  let manifest: ExtensionManifest | undefined;
  try {
    manifest = ExtensionManifestSchema.parse(JSON.parse(installed.manifest));
  } catch {
    /* Invalid metadata must not enable execution. */
  }
  const ui = manifest?.contributes.filter((c) => c.point === "ui") ?? [];
  const selected = ui.find((c) => c.id === contribution);
  const invoke = async (
    method: "ui.render" | "ui.action",
    event?: PersonaViewAction,
    values: Record<string, string> = {},
  ) => {
    if (!selected?.methods.includes(method)) return;
    const params = PersonaUIParamsSchema.parse({
      contribution,
      state,
      ...(event ? { action: event.id, values } : {}),
      placement: "extension_page",
      size: "large",
      ui_version: 15,
    });
    await action.act<PersonaViewView | { view?: PersonaViewView; toast?: string }>(
      "call",
      { runId, contribution: `ui:${contribution}`, method, params },
      (result) => {
        if ("sections" in result) setView(PersonaViewSchema.parse(result));
        else {
          const response = PersonaViewActionResultSchema.parse(result);
          if (response.view) setView(response.view);
          else if (response.items) setView({ sections: [{ items: response.items }] });
          else if (response.lines)
            setView({
              sections: [
                {
                  items: [
                    {
                      type: "code",
                      path: response.lines.path,
                      start_line: response.lines.start,
                      text: response.lines.lines.join("\n"),
                    },
                  ],
                },
              ],
            });
          setToast(response.toast ?? "");
          setUrl(response.open_url ?? "");
          if (response.push?.state) setState(response.push.state);
        }
      },
    );
  };
  return (
    <>
      <Text>
        执行状态：{running ? "已启动" : "未启动"} · 界面：{contribution || "未选择"}
      </Text>
      {toast && <Text>{toast}</Text>}
      {url && <Button onPress={() => openViewUrl(url)}>打开扩展返回链接</Button>}
      {!manifest && <Text style={styles.error}>已安装清单无效，不能执行。</Text>}
      <Button
        disabled={!manifest || running || !action.available("start")}
        onPress={() => {
          attemptedStart.current = true;
          stopped.current = false;
          pendingStart.current = action.act("start", { packageId: installed.id, runId }, () =>
            setRunning(true),
          );
        }}
      >
        启动扩展
      </Button>
      <Choices
        label="扩展界面贡献"
        value={contribution}
        values={ui.map((c) => [c.id, c.id])}
        onChange={setContribution}
      />
      <Input label="扩展界面状态" value={state} onChange={setState} />
      <Button
        disabled={!running || !selected?.methods.includes("ui.render") || !action.available("call")}
        onPress={() => invoke("ui.render")}
      >
        渲染扩展界面
      </Button>
      {view && (
        <ExtensionView
          view={view}
          disabled={
            !running || !selected?.methods.includes("ui.action") || !action.available("call")
          }
          dispatch={(event, values) => invoke("ui.action", event, values)}
        />
      )}
      <Button
        disabled={!running || !action.available("stop")}
        onPress={() =>
          action.act("stop", { runId }, () => {
            stopped.current = true;
            setRunning(false);
            setView(undefined);
          })
        }
      >
        停止扩展
      </Button>
      <Feedback {...action} />
    </>
  );
}
