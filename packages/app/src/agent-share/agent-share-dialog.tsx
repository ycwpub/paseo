import { useCallback, useMemo, useState } from "react";
import { formatSystemDateTime } from "@/utils/system-clock";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import * as Clipboard from "expo-clipboard";
import type { AgentShareDescriptor } from "@getpaseo/protocol/messages";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { getDesktopHost } from "@/desktop/host";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { openExternalUrl } from "@/utils/open-external-url";

type ShareMode = "link" | "image";

async function blobToDataUrl(blob: Blob): Promise<string> {
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("无法读取图片数据"));
    });
    reader.addEventListener("error", () => reject(reader.error ?? new Error("无法读取图片数据")));
    reader.readAsDataURL(blob);
  });
}

async function copyImageToClipboard(imageUrl: string): Promise<void> {
  const response = await fetch(imageUrl);
  if (!response.ok) {
    throw new Error(`图片下载失败（HTTP ${response.status}）`);
  }
  const blob = await response.blob();
  const imageDataUrl = await blobToDataUrl(blob);
  const copyElement = getDesktopHost()?.browser?.copyElement;
  if (typeof copyElement === "function" && (await copyElement({ imageDataUrl }))) {
    return;
  }

  if (
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function" &&
    typeof ClipboardItem !== "undefined"
  ) {
    await navigator.clipboard.write([new ClipboardItem({ [blob.type || "image/png"]: blob })]);
    return;
  }

  throw new Error("当前平台不支持复制图片到剪切板");
}

export function AgentShareControl({ serverId, agentId }: { serverId: string; agentId: string }) {
  const supported = useHostFeature(serverId, "agentConversationSharing");
  const client = useHostRuntimeClient(serverId);
  const [visible, setVisible] = useState(false);
  const [share, setShare] = useState<AgentShareDescriptor | null>(null);
  const [pending, setPending] = useState<"create" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [includeDetails, setIncludeDetails] = useState(false);
  const [shareMode, setShareMode] = useState<ShareMode>("link");
  const header = useMemo<SheetHeader>(() => ({ title: "分享会话" }), []);
  const open = useCallback(() => setVisible(true), []);
  const close = useCallback(() => setVisible(false), []);
  const selectLinkMode = useCallback(() => setShareMode("link"), []);
  const selectImageMode = useCallback(() => setShareMode("image"), []);

  const createShare = useCallback(async () => {
    if (!client) {
      setError("主机未连接");
      return;
    }
    setPending("create");
    setError(null);
    setNotice(null);
    try {
      const result = await client.createAgentShare({ agentId, includeDetails });
      if (result.error || !result.share) throw new Error(result.error ?? "生成分享失败");
      const previous = share;
      setShare(result.share);
      if (previous) {
        void client.deleteAgentShare({ shareId: previous.shareId }).catch(() => undefined);
      }
    } catch (shareError) {
      setError(shareError instanceof Error ? shareError.message : String(shareError));
    } finally {
      setPending(null);
    }
  }, [agentId, client, includeDetails, share]);

  const copyLink = useCallback(async () => {
    if (!share) return;
    try {
      await Clipboard.setStringAsync(share.url);
      setNotice("分享链接已复制");
      setError(null);
    } catch (copyError) {
      setError(copyError instanceof Error ? copyError.message : String(copyError));
    }
  }, [share]);

  const openPage = useCallback(async () => {
    if (!share) return;
    try {
      await openExternalUrl(share.url);
    } catch (openError) {
      setError(openError instanceof Error ? openError.message : String(openError));
    }
  }, [share]);

  const openImage = useCallback(async () => {
    if (!share) return;
    try {
      await openExternalUrl(share.imageUrl);
    } catch (openError) {
      setError(openError instanceof Error ? openError.message : String(openError));
    }
  }, [share]);

  const copyImage = useCallback(async () => {
    if (!share) return;
    try {
      await copyImageToClipboard(share.imageUrl);
      setNotice("图片已复制到剪切板");
      setError(null);
    } catch (copyError) {
      setError(copyError instanceof Error ? copyError.message : String(copyError));
    }
  }, [share]);

  const revoke = useCallback(async () => {
    if (!client || !share) return;
    setPending("delete");
    setError(null);
    setNotice(null);
    try {
      const result = await client.deleteAgentShare({ shareId: share.shareId });
      if (result.error || !result.deleted) throw new Error(result.error ?? "撤销分享失败");
      setShare(null);
      setNotice("分享已撤销");
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : String(deleteError));
    } finally {
      setPending(null);
    }
  }, [client, share]);

  if (!supported) return null;

  return (
    <>
      <View style={styles.triggerRow}>
        <Button size="sm" variant="ghost" onPress={open} testID="agent-share-open">
          分享
        </Button>
      </View>
      <AdaptiveModalSheet
        header={header}
        visible={visible}
        onClose={close}
        desktopMaxWidth={560}
        testID="agent-share-dialog"
      >
        <View style={styles.content}>
          <Text style={styles.description}>
            生成当前会话的只读静态快照。默认只包含问题和最终结果；开启下方选项后，额外包含思考过程和工具调用。
            快照不会随后续对话更新，拥有链接的人可以查看内容。
          </Text>
          {error ? <Alert variant="error" title="分享操作失败" description={error} /> : null}
          {notice ? <Text style={styles.notice}>{notice}</Text> : null}
          <View style={styles.modeOptions}>
            <Button
              size="sm"
              variant={shareMode === "link" ? "secondary" : "outline"}
              onPress={selectLinkMode}
            >
              分享链接
            </Button>
            <Button
              size="sm"
              variant={shareMode === "image" ? "secondary" : "outline"}
              onPress={selectImageMode}
            >
              生成图片
            </Button>
          </View>
          {share ? (
            <View style={styles.shareCard}>
              <Text style={styles.title}>{share.title}</Text>
              {shareMode === "link" ? (
                <Text
                  selectable
                  accessibilityRole="link"
                  onPress={openPage}
                  style={styles.link}
                  testID="agent-share-link"
                >
                  {share.url}
                </Text>
              ) : (
                <Text style={styles.hint}>图片已生成，可直接复制到剪切板后粘贴。</Text>
              )}
              <Text style={styles.hint}>创建时间：{formatSystemDateTime(share.createdAt)}</Text>
              <View style={styles.actions}>
                {shareMode === "link" ? (
                  <>
                    <Button size="sm" variant="outline" onPress={copyLink}>
                      复制链接
                    </Button>
                    <Button size="sm" variant="outline" onPress={openPage}>
                      查看静态页面
                    </Button>
                  </>
                ) : (
                  <Button size="sm" variant="outline" onPress={copyImage}>
                    复制图片到剪切板
                  </Button>
                )}
                <Button size="sm" variant="outline" onPress={openImage}>
                  打开长图
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  loading={pending === "delete"}
                  disabled={pending !== null}
                  onPress={revoke}
                >
                  撤销分享
                </Button>
              </View>
            </View>
          ) : null}
          <View style={styles.detailOption}>
            <Switch
              value={includeDetails}
              onValueChange={setIncludeDetails}
              accessibilityLabel="包含思考和工具调用"
            />
            <Text style={styles.detailOptionText}>包含思考和工具调用</Text>
          </View>
          <Button
            onPress={createShare}
            loading={pending === "create"}
            disabled={!client || pending !== null}
            testID="agent-share-create"
          >
            {share ? "重新生成分享" : "生成分享"}
          </Button>
        </View>
      </AdaptiveModalSheet>
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  triggerRow: {
    alignItems: "flex-end",
    paddingHorizontal: theme.spacing[3],
    paddingTop: theme.spacing[2],
  },
  content: {
    gap: theme.spacing[4],
    padding: theme.spacing[6],
  },
  description: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 20,
  },
  notice: {
    color: theme.colors.success,
    fontSize: theme.fontSize.sm,
  },
  shareCard: {
    backgroundColor: theme.colors.surface2,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    gap: theme.spacing[2],
    padding: theme.spacing[4],
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
  link: {
    color: theme.colors.primary,
    fontSize: theme.fontSize.sm,
  },
  hint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  detailOption: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  modeOptions: {
    flexDirection: "row",
    gap: theme.spacing[2],
  },
  detailOptionText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
