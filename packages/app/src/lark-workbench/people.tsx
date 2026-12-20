/* oxlint-disable react-perf/jsx-no-new-object-as-prop, react-perf/jsx-no-new-function-as-prop -- Avatar dimensions and scoped profile controls bind current identities. */
import { useEffect, useState } from "react";
import { Image, ScrollView, Text, View, useWindowDimensions } from "react-native";
import type { LarkWorkbenchProfile } from "@getpaseo/protocol/channel/lark/workbench-types";
import { PressHighlight as Pressable } from "@/components/ui/press-highlight";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { deriveIdentityColorName, identityColor } from "@/styles/identity-colors";
import type { WorkbenchRequest } from "./inbox";
import { useWorkbenchStyles } from "./styles";

export function WorkbenchAvatar({
  name,
  url,
  size = 36,
  shape = "rounded",
}: {
  name: string;
  url?: string;
  size?: number;
  shape?: "rounded" | "circle";
}) {
  const styles = useWorkbenchStyles();
  const [failed, setFailed] = useState<string>();
  const uri = url && /^(https?:\/\/|data:image\/)/u.test(url) ? url : undefined;
  const radius = shape === "circle" ? size / 2 : Math.round(size * 0.28);
  const frame = { width: size, height: size, borderRadius: radius };
  return uri && failed !== uri ? (
    <Image
      source={{ uri }}
      style={frame}
      accessibilityLabel={`${name}的头像`}
      onError={() => setFailed(uri)}
    />
  ) : (
    <View
      style={[
        styles.avatarFrame,
        frame,
        { backgroundColor: identityColor(deriveIdentityColorName(name || "?")) },
      ]}
      accessibilityRole="image"
      accessibilityLabel={`${name}的头像`}
    >
      <Text style={[styles.avatar, { fontSize: Math.max(11, Math.round(size * 0.42)) }]}>
        {Array.from(name.trim())[0] || "?"}
      </Text>
    </View>
  );
}

export function WorkbenchIdentity({
  name,
  avatarUrl,
  onPress,
  size,
  secondary,
  shape = "circle",
}: {
  name: string;
  avatarUrl?: string;
  onPress?: () => void;
  size?: number;
  secondary?: boolean;
  shape?: "rounded" | "circle";
}) {
  const styles = useWorkbenchStyles();
  const content = (
    <>
      <WorkbenchAvatar name={name} url={avatarUrl} size={size} shape={shape} />
      <Text numberOfLines={1} style={[secondary ? styles.text : styles.title, styles.identityName]}>
        {name}
      </Text>
    </>
  );
  return onPress ? (
    <Pressable
      style={styles.identity}
      highlightStyle={styles.selected}
      accessibilityRole="button"
      accessibilityLabel={`查看${name}的资料`}
      onPress={onPress}
    >
      {content}
    </Pressable>
  ) : (
    <View style={styles.identity}>{content}</View>
  );
}

export function WorkbenchProfileCard({
  accountId,
  userId,
  name,
  avatarUrl,
  request,
  onClose,
}: {
  accountId: string;
  userId: string;
  name: string;
  avatarUrl?: string;
  request: WorkbenchRequest;
  onClose: () => void;
}) {
  const styles = useWorkbenchStyles();
  const { width, height } = useWindowDimensions();
  const [profile, setProfile] = useState<LarkWorkbenchProfile>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(undefined);
    setProfile(undefined);
    void request({ op: "profile", accountId, userId })
      .then((result) => {
        if (!active) return;
        if (result.error) throw new Error(result.error);
        if (result.profile?.accountId !== accountId || result.profile.userId !== userId)
          throw new Error("未读取到当前用户的资料，请重试。");
        setProfile(result.profile);
        return result.profile;
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [accountId, userId, request, revision]);
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.profileBackdrop}>
        <View
          testID="workbench-user-profile"
          accessibilityViewIsModal
          style={[
            styles.profileCard,
            { width: Math.max(0, Math.min(440, width - 32)), maxHeight: Math.max(0, height - 48) },
          ]}
        >
          <View style={styles.row}>
            <Text style={[styles.title, styles.identityName]}>用户资料</Text>
            <Button variant="ghost" accessibilityLabel="关闭用户资料" onPress={onClose}>
              关闭
            </Button>
          </View>
          <ScrollView>
            <View style={styles.profileContent}>
              <WorkbenchIdentity
                name={profile?.name || name}
                avatarUrl={profile?.avatarUrl || avatarUrl}
                size={56}
              />
              <Text style={styles.muted}>用户 ID</Text>
              <Text selectable style={styles.text} testID="workbench-profile-user-id">
                {profile?.userId || userId}
              </Text>
              {loading ? (
                <Text accessibilityLiveRegion="polite" style={styles.muted}>
                  正在读取资料…
                </Text>
              ) : null}
              {error ? (
                <Text accessibilityRole="alert" style={styles.error}>
                  {error}
                </Text>
              ) : null}
              {profile ? (
                <>
                  {profile.error ? (
                    <Text accessibilityRole="alert" style={styles.error}>
                      {profile.error}
                    </Text>
                  ) : null}
                  <Text style={styles.muted}>邮箱</Text>
                  <Text selectable style={styles.text}>
                    {profile.email?.trim() || "未提供或不可见"}
                  </Text>
                  <Text style={styles.muted}>部门</Text>
                  <Text selectable style={styles.text}>
                    {profile.departmentNames?.filter(Boolean).join(" / ") || "未提供或不可见"}
                  </Text>
                  {profile.departmentError ? (
                    <Text style={styles.error}>{profile.departmentError}</Text>
                  ) : null}
                </>
              ) : null}
              <Button
                variant="outline"
                disabled={loading}
                accessibilityLabel="重新读取资料"
                onPress={() => setRevision((value) => value + 1)}
              >
                重新读取资料
              </Button>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
