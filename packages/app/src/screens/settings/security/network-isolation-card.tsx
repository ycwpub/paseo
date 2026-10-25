import React from "react";
import { Text, View } from "react-native";
import { useHostFeature } from "@/runtime/host-features";
import { settingsStyles } from "@/styles/settings";
import { HelperInstallCard } from "./helper-install-card";
import type { useHelperInstall } from "./use-helper-install";

export function NetworkIsolationCard({
  serverId,
  controller,
}: {
  serverId: string;
  controller: ReturnType<typeof useHelperInstall>;
}) {
  const macSeatbelt = useHostFeature(serverId, "macSeatbeltNetworkIsolation");
  const ready = useHostFeature(serverId, "projectExternalProxy");
  if (!macSeatbelt) return <HelperInstallCard serverId={serverId} controller={controller} />;
  return (
    <View style={settingsStyles.row} testID="mac-seatbelt-network-isolation">
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle}>
          {ready ? "macOS 网络隔离已就绪" : "macOS 网络隔离自检失败"}
        </Text>
        <Text style={settingsStyles.rowHint}>
          {ready
            ? "无需安装 helper。开启后，新启动的 Project 任务及子进程只能连接外部代理；不使用代理的程序无法联网。"
            : "当前 Host 无法验证网络隔离，已阻止开启代理。"}
        </Text>
        <Text style={settingsStyles.rowHint}>
          其他本地端口和系统服务调用也会被限制，依赖它们的工具可能无法使用。
        </Text>
      </View>
    </View>
  );
}
