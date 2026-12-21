import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import type {
  DiskCleanupCategory,
  DiskCleanupScan,
  DiskCleanupSuggestion,
  SystemInspection,
} from "@getpaseo/protocol/system-processes";
import { Button } from "@/components/ui/button";
import { settingsStyles } from "@/styles/settings";
import { formatSystemDateTime } from "@/utils/system-clock";
import { processStyles as styles } from "./styles";
import { useDiskCleanupScan } from "./use-disk-cleanup-scan";

const CATEGORY_LABELS: Record<DiskCleanupCategory, { title: string; description: string }> = {
  "paseo-log": {
    title: "Paseo 历史日志",
    description: "轮转后的旧 daemon 日志，可安全删除；当前 daemon.log 不在列表中。",
  },
  "paseo-cache": {
    title: "Paseo 缓存",
    description: "Paseo 运行缓存，删除后会自动重建。",
  },
  "paseo-recovery": {
    title: "Paseo 恢复快照",
    description: "历史恢复与迁移快照，确认不再需要后可删除。",
  },
  "paseo-deployment": {
    title: "Paseo 部署产物",
    description: "历史部署或安装产物，确认不再需要后可删除。",
  },
  "paseo-backup": {
    title: "Paseo 备份",
    description: "升级或迁移前保留的备份，确认无需回滚后可删除。",
  },
  "package-cache": {
    title: "包管理器缓存",
    description: "npm / pnpm / yarn 下载缓存，删除后下次安装会重新下载。",
  },
  "system-cache": {
    title: "系统与应用缓存",
    description: "日志与缓存目录，删除后应用会按需重建；清理缓存前建议先退出相关应用。",
  },
  "developer-cache": {
    title: "开发工具缓存",
    description: "构建与工具缓存，删除后首次使用会重新生成；可能包含本地临时产物，请先确认。",
  },
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return unit === 0
    ? `${Math.round(value)} B`
    : `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${minutes} 分钟`;
  return `${minutes} 分钟`;
}

function hostLabel(data: SystemInspection): string {
  if (!data.host) return "主机信息不可用";
  return `主机 ${data.host.hostname} · ${data.host.platform}/${data.host.arch}`;
}

function UsageBar({ percent, danger = false }: { percent: number; danger?: boolean }) {
  const width = `${Math.min(100, Math.max(0, percent))}%` as `${number}%`;
  return (
    <View style={styles.barTrack}>
      <View style={[styles.barFill, danger && styles.barDanger, { width }]} />
    </View>
  );
}

function SuggestionCard({ item, index }: { item: DiskCleanupSuggestion; index: number }) {
  const meta = CATEGORY_LABELS[item.category];
  const safe = item.risk === "safe";
  return (
    <View style={settingsStyles.card} testID={`system-disk-suggestion-${index}`}>
      <View style={styles.card}>
        <View style={styles.row}>
          <Text style={[styles.heading, styles.grow]}>{meta.title}</Text>
          <Text style={[styles.badge, safe ? styles.badgeSafe : styles.badgeCaution]}>
            {safe ? "可安全删除" : "谨慎清理"}
          </Text>
        </View>
        <Text style={styles.text}>
          {item.sizeBytes === null ? "大小暂无法统计" : `预计可释放 ${formatBytes(item.sizeBytes)}`}
        </Text>
        <Text selectable style={styles.mono}>
          {item.path}
        </Text>
        <Text style={styles.muted}>{meta.description}</Text>
      </View>
    </View>
  );
}

export function SystemCpuPanel({ data }: { data: SystemInspection }) {
  const cpu = data.cpu;
  const topProcesses = useMemo(
    () => [...data.processes].sort((a, b) => b.cpuPercent - a.cpuPercent).slice(0, 5),
    [data.processes],
  );
  if (!cpu) return <Text style={styles.muted}>当前主机未返回 CPU 信息，请升级 daemon。</Text>;
  const usedMemory = Math.max(0, cpu.memoryTotalBytes - cpu.memoryAvailableBytes);
  const memoryPercent = cpu.memoryTotalBytes > 0 ? (usedMemory / cpu.memoryTotalBytes) * 100 : 0;
  return (
    <View style={styles.section}>
      <View style={styles.row}>
        <Text style={[styles.heading, styles.grow]}>主机 CPU</Text>
        <Text style={styles.muted}>检查时间 {formatSystemDateTime(data.checkedAt)}</Text>
      </View>
      <Text style={styles.muted}>{hostLabel(data)} · 每 5 秒刷新，数据来自 daemon 所在主机。</Text>
      <View style={settingsStyles.card} testID="system-cpu-summary">
        <View style={styles.card}>
          <Text style={styles.heading}>CPU 总使用率 {cpu.usagePercent.toFixed(1)}%</Text>
          <UsageBar percent={cpu.usagePercent} />
          <Text style={styles.text}>
            {cpu.coreCount} 个逻辑核心 · 负载均值{" "}
            {cpu.loadAverage.map((value) => value.toFixed(2)).join(" / ")}
          </Text>
          <Text style={styles.text}>
            内存 {formatBytes(usedMemory)} / {formatBytes(cpu.memoryTotalBytes)}（可用{" "}
            {formatBytes(cpu.memoryAvailableBytes)}）
          </Text>
          <UsageBar percent={memoryPercent} />
          <Text style={styles.muted}>已运行 {formatUptime(cpu.uptimeSeconds)}</Text>
        </View>
      </View>
      {cpu.cores.length > 0 && (
        <>
          <Text style={styles.heading}>每核心使用率</Text>
          <View style={styles.coreGrid}>
            {cpu.cores.map((core) => (
              <View
                key={core.index}
                style={styles.coreCard}
                testID={`system-cpu-core-${core.index}`}
              >
                <Text style={styles.text}>核心 {core.index + 1}</Text>
                <Text style={styles.muted}>{core.usagePercent.toFixed(1)}%</Text>
                <UsageBar percent={core.usagePercent} />
              </View>
            ))}
          </View>
        </>
      )}
      {topProcesses.length > 0 && (
        <>
          <Text style={styles.heading}>CPU 占用最高的进程</Text>
          <Text style={styles.muted}>进程 CPU 为自启动以来的平均占用，仅供参考。</Text>
          <View style={settingsStyles.card}>
            <View style={styles.card}>
              {topProcesses.map((item) => (
                <Text key={item.pid} style={styles.text} testID={`system-cpu-process-${item.pid}`}>
                  {item.application} · PID {item.pid} · CPU {item.cpuPercent.toFixed(1)}% · 内存{" "}
                  {formatBytes(item.memoryBytes)}
                </Text>
              ))}
            </View>
          </View>
        </>
      )}
    </View>
  );
}

function DiskCleanupSection({
  scan,
  scanning,
  scanError,
  onRescan,
}: {
  scan: DiskCleanupScan | null;
  scanning: boolean;
  scanError: string | null;
  onRescan: () => void;
}) {
  const knownTotal = (scan?.suggestions ?? []).reduce(
    (sum, item) => sum + (item.sizeBytes ?? 0),
    0,
  );
  return (
    <>
      <View style={styles.row}>
        <Text style={[styles.heading, styles.grow]}>磁盘优化建议</Text>
        <Button
          testID="system-disk-rescan"
          variant="outline"
          disabled={scanning}
          onPress={onRescan}
        >
          {scanning && !scan ? "分析中…" : "重新扫描"}
        </Button>
      </View>
      <Text style={styles.muted}>
        以下为只读建议，不会自动删除任何文件；删除前请确认路径内容。较大的缓存目录分析可能需要十几秒。
      </Text>
      {(scanError || scan?.scanError) && (
        <Text accessibilityRole="alert" style={styles.error}>
          {scanError || scan?.scanError}
        </Text>
      )}
      {!scan && !scanError && (
        <Text style={styles.muted}>{scanning ? "正在分析可清理项…" : "尚未分析可清理项。"}</Text>
      )}
      {scan && (
        <>
          <Text style={styles.muted}>
            分析时间 {formatSystemDateTime(scan.scannedAt)} · 共 {scan.suggestions.length} 项
            {knownTotal > 0 ? ` · 已知项合计约 ${formatBytes(knownTotal)}` : ""}
          </Text>
          {scan.suggestions.length === 0 && !scan.scanError && (
            <Text style={styles.muted}>未发现可清理项。</Text>
          )}
          {scan.suggestions.map((item, index) => (
            <SuggestionCard key={item.id} item={item} index={index} />
          ))}
        </>
      )}
      {scanning && scan && <Text style={styles.muted}>正在重新分析可清理项…</Text>}
    </>
  );
}

export function SystemDiskPanel({ serverId, data }: { serverId: string; data: SystemInspection }) {
  const {
    scan,
    scanning,
    error: scanError,
    rescan,
  } = useDiskCleanupScan(serverId, Boolean(data.disk));
  const rescanClick = useCallback(() => {
    void rescan().catch(() => {});
  }, [rescan]);
  const disk = data.disk;
  if (!disk) return <Text style={styles.muted}>当前主机未返回磁盘信息，请升级 daemon。</Text>;
  return (
    <View style={styles.section}>
      <View style={styles.row}>
        <Text style={[styles.heading, styles.grow]}>主机磁盘</Text>
        <Text style={styles.muted}>检查时间 {formatSystemDateTime(data.checkedAt)}</Text>
      </View>
      <Text style={styles.muted}>{hostLabel(data)} · 每 5 秒刷新，数据来自 daemon 所在主机。</Text>
      {data.diskError && (
        <Text accessibilityRole="alert" style={styles.error}>
          {data.diskError}
        </Text>
      )}
      <Text style={styles.heading}>磁盘使用情况</Text>
      {disk.volumes.length === 0 && !data.diskError && (
        <Text style={styles.muted}>未发现可显示的磁盘卷。</Text>
      )}
      {disk.volumes.map((volume, index) => (
        <View
          key={`${volume.mountPoint}-${volume.filesystem}`}
          style={settingsStyles.card}
          testID={`system-disk-volume-${index}`}
        >
          <View style={styles.card}>
            <Text style={styles.heading}>{volume.mountPoint}</Text>
            <Text style={styles.muted}>{volume.filesystem}</Text>
            <Text style={volume.usagePercent >= 90 ? styles.error : styles.text}>
              已用 {formatBytes(volume.usedBytes)} / {formatBytes(volume.totalBytes)} · 可用{" "}
              {formatBytes(volume.availableBytes)} · {volume.usagePercent}%
            </Text>
            <UsageBar percent={volume.usagePercent} danger={volume.usagePercent >= 90} />
          </View>
        </View>
      ))}
      <DiskCleanupSection
        scan={scan}
        scanning={scanning}
        scanError={scanError}
        onRescan={rescanClick}
      />
    </View>
  );
}
