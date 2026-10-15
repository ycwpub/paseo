import { useCallback, useState } from "react";
import { Modal, Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

export interface AuthorizationNotice {
  key: string;
  title: string;
  message: string;
  actionLabel: string;
  openAuthorization: () => Promise<void>;
  setupAuthorization?: () => Promise<void>;
  setupLabel?: string;
  setupRedirectUri?: string;
  verifyAuthorization?: () => Promise<void>;
  authorizationUrl?: string;
}

export function AuthorizationNoticeDialog({
  notice,
  onDismiss,
}: {
  notice: AuthorizationNotice | null;
  onDismiss: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [settingUp, setSettingUp] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const setup = useCallback(async () => {
    if (!notice?.setupAuthorization) return;
    setError(null);
    setSettingUp(true);
    try {
      await notice.setupAuthorization();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSettingUp(false);
    }
  }, [notice]);
  const setupPressed = useCallback(() => void setup(), [setup]);
  const authorize = useCallback(async () => {
    if (!notice) return;
    setError(null);
    setOpening(true);
    try {
      await notice.openAuthorization();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setOpening(false);
    }
  }, [notice]);
  const authorizePressed = useCallback(() => void authorize(), [authorize]);
  const verify = useCallback(async () => {
    if (!notice?.verifyAuthorization) return;
    setError(null);
    setVerifying(true);
    try {
      await notice.verifyAuthorization();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setVerifying(false);
    }
  }, [notice]);
  const verifyPressed = useCallback(() => void verify(), [verify]);
  if (!notice) return null;
  return (
    <Modal transparent visible animationType="fade" onRequestClose={onDismiss}>
      <View style={styles.backdrop}>
        <View style={styles.dialog}>
          <Text style={styles.title}>{notice.title}</Text>
          <Text selectable style={styles.message}>
            {notice.message}
          </Text>
          {notice.setupRedirectUri ? (
            <Text selectable style={styles.redirectUri}>
              {notice.setupRedirectUri}
            </Text>
          ) : null}
          {notice.authorizationUrl ? (
            <Text selectable style={styles.redirectUri}>
              {notice.authorizationUrl}
            </Text>
          ) : null}
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <View style={styles.actions}>
            <Pressable accessibilityRole="button" onPress={onDismiss} style={styles.secondary}>
              <Text style={styles.secondaryText}>稍后处理</Text>
            </Pressable>
            {notice.setupAuthorization ? (
              <Pressable
                accessibilityRole="button"
                disabled={settingUp}
                onPress={setupPressed}
                style={styles.secondary}
              >
                <Text style={styles.secondaryText}>
                  {settingUp ? "正在打开…" : (notice.setupLabel ?? "打开设置")}
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              disabled={opening}
              onPress={authorizePressed}
              style={styles.primary}
            >
              <Text style={styles.primaryText}>{opening ? "正在打开…" : notice.actionLabel}</Text>
            </Pressable>
            {notice.verifyAuthorization ? (
              <Pressable
                accessibilityRole="button"
                disabled={verifying}
                onPress={verifyPressed}
                style={styles.primary}
              >
                <Text style={styles.primaryText}>{verifying ? "正在校验…" : "已授权，校验"}</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create((theme) => ({
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    backgroundColor: "rgba(0,0,0,0.55)",
    justifyContent: "center",
    padding: theme.spacing[6],
  },
  dialog: {
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    gap: theme.spacing[3],
    maxWidth: 560,
    padding: theme.spacing[4],
    width: "100%",
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  message: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  redirectUri: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.sm },
  actions: { flexDirection: "row", gap: theme.spacing[2], justifyContent: "flex-end" },
  primary: {
    backgroundColor: theme.colors.accent,
    borderRadius: theme.borderRadius.md,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  primaryText: { color: theme.colors.accentForeground, fontSize: theme.fontSize.sm },
  secondary: {
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  secondaryText: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
}));
