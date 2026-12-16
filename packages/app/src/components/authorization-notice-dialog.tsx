import { useCallback, useState } from "react";
import { Modal, Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import { StyleSheet } from "react-native-unistyles";
import { useOverlayRegistration, type KeyboardInputEvent } from "@/keyboard";
import { useGlobalOverlayLayer } from "@/lib/overlay-root";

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
  const layer = useGlobalOverlayLayer("modal", notice !== null);
  const handleKeyDown = useCallback(
    (event: KeyboardInputEvent) => {
      if (event.key !== "Escape") return false;
      event.preventDefault();
      onDismiss();
      return true;
    },
    [onDismiss],
  );
  // The native Web modal traps focus too. Register this dialog above any open menu so
  // both focus managers agree on the owner instead of redirecting focus to each other.
  const setScope = useOverlayRegistration({
    active: notice !== null,
    layer,
    keys: ["Escape"],
    onKeyDown: handleKeyDown,
  });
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
      <View ref={setScope} style={styles.backdrop} testID="authorization-notice-dialog">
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
            <Button variant="outline" onPress={onDismiss}>
              稍后处理
            </Button>
            {notice.setupAuthorization ? (
              <Button
                variant="outline"
                accessibilityRole="button"
                disabled={settingUp}
                onPress={setupPressed}
              >
                {settingUp ? "正在打开…" : (notice.setupLabel ?? "打开设置")}
              </Button>
            ) : null}
            <Button
              variant="default"
              accessibilityRole="button"
              disabled={opening}
              onPress={authorizePressed}
            >
              {opening ? "正在打开…" : notice.actionLabel}
            </Button>
            {notice.verifyAuthorization ? (
              <Button
                variant="secondary"
                accessibilityRole="button"
                disabled={verifying}
                onPress={verifyPressed}
              >
                {verifying ? "正在校验…" : "已授权，校验"}
              </Button>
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
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
    justifyContent: "flex-end",
  },
}));
