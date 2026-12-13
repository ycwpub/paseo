/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Settings fields represent an explicit local configuration change. */
import { useEffect, useState } from "react";
import { usePersona } from "../personal-assistant/context";
import { errorMessage } from "../personal-assistant/rpc";
import {
  Button,
  Choices,
  Feedback,
  Input,
  Panel,
  Text,
  styles,
  confirmRemove,
} from "../personal-assistant/ui";
import {
  localHostSupported,
  readLocalHostSettings,
  saveLocalHostSettings,
  type LocalHostSettings,
} from "./local-host";
export function NativeSettings() {
  const { serverId } = usePersona();
  const [settings, setSettings] = useState<LocalHostSettings | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void readLocalHostSettings()
      .then((s) => {
        if (active) setSettings(s);
        return undefined;
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, []);
  const save = async () => {
    if (!settings || !serverId) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await saveLocalHostSettings({ ...settings, serverId });
      setNotice("本机原生配置已保存；连接与系统授权由原生客户端处理。");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title="本机原生设置">
      {!localHostSupported && (
        <Text style={styles.muted}>当前浏览器没有本机原生配置入口；没有启动原生执行器。</Text>
      )}
      {settings && (
        <>
          <Input
            label="本机设备名称"
            value={settings.name}
            onChange={(name) => setSettings((s) => s && { ...s, name })}
          />
          <Choices
            label="本机原生连接"
            value={String(settings.enabled)}
            values={[
              ["false", "关闭连接"],
              ["true", "开启连接"],
            ]}
            onChange={(v) => setSettings((s) => s && { ...s, enabled: v === "true" })}
          />
          <Choices
            label="本机独立 Health 授权"
            value={String(settings.healthOptIn)}
            values={[
              ["false", "不开放 Health"],
              ["true", "开放 Health"],
            ]}
            onChange={(v) => setSettings((s) => s && { ...s, healthOptIn: v === "true" })}
          />
          <Text>目标主机：{serverId ?? "未选择"}</Text>
          <Button
            disabled={busy || !serverId || !settings.name.trim()}
            onPress={() => confirmRemove("保存本机原生配置", save)}
          >
            保存本机原生配置
          </Button>
        </>
      )}
      <Feedback busy={busy} error={error} notice={notice} />
    </Panel>
  );
}
