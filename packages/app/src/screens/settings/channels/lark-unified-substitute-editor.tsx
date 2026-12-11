import { useCallback, useState, type ComponentProps } from "react";
import { View } from "react-native";
import type { LarkSubstituteMode } from "@getpaseo/protocol/messages";
import type { LarkUserMode } from "@getpaseo/protocol/channel/lark/user-identity";
import { SelectField } from "@/components/ui/select-field";
import { useHostFeature } from "@/runtime/host-features";
import { LarkSubstituteModeEditor } from "./lark-substitute-mode-editor";
import { LarkUserModeEditorPage } from "./lark-user-identity-pages";
import { personalLayout } from "./lark-user-identity-layout";

export type LarkSubstituteSelection =
  | { identity: "bot"; mode: LarkSubstituteMode }
  | { identity: "user"; mode: LarkUserMode };
const identities = [
  { id: "bot", value: "bot" as const, label: "机器人身份" },
  { id: "user", value: "user" as const, label: "用户身份" },
];
const displays = { bot: { label: "机器人身份" }, user: { label: "用户身份" } };
const hidden = { display: "none" as const };

export function LarkUnifiedSubstituteEditor({
  selection,
  onCancel,
  onChatDirectoryChange,
  ...props
}: Omit<ComponentProps<typeof LarkSubstituteModeEditor>, "mode" | "showAnswerIdentity"> & {
  selection?: LarkSubstituteSelection | null;
  onCancel: () => void;
  onChatDirectoryChange?: (onBack: (() => void) | null) => void;
}) {
  const userSupported = useHostFeature(props.serverId, "larkUserIdentity");
  const botSupported = useHostFeature(props.serverId, "larkSubstituteModes");
  const [identity, setIdentity] = useState<"bot" | "user">(
    selection?.identity ?? (botSupported ? "bot" : "user"),
  );
  const [visited, setVisited] = useState({ bot: identity === "bot", user: identity === "user" });
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const directoryChange = useCallback(
    (onBack: (() => void) | null) => {
      setDirectoryOpen(!!onBack);
      onChatDirectoryChange?.(onBack);
    },
    [onChatDirectoryChange],
  );
  const changeIdentity = useCallback((value: "bot" | "user") => {
    setIdentity(value);
    setVisited((previous) => ({ ...previous, [value]: true }));
  }, []);
  return (
    <View style={personalLayout.editor}>
      <View style={directoryOpen ? hidden : undefined}>
        <SelectField
          label="回答身份"
          value={identity}
          selectedDisplay={displays[identity]}
          options={identities.filter((option) =>
            option.value === "bot" ? botSupported : userSupported,
          )}
          onChange={changeIdentity}
          disabled={!!selection}
          placeholder="选择回答身份"
          emptyText="暂无可用身份"
          hint={selection ? "已有替身的身份固定；如需其他身份，请创建新的替身模式。" : undefined}
        />
      </View>
      {visited.bot ? (
        <View style={identity === "bot" ? undefined : hidden}>
          <LarkSubstituteModeEditor
            {...props}
            mode={selection?.identity === "bot" ? selection.mode : null}
            showAnswerIdentity={false}
          />
        </View>
      ) : null}
      {visited.user ? (
        <View style={identity === "user" ? undefined : hidden}>
          <LarkUserModeEditorPage
            serverId={props.serverId}
            mode={selection?.identity === "user" ? selection.mode : null}
            onSaved={props.onSaved}
            onCancel={onCancel}
            onChatDirectoryChange={directoryChange}
          />
        </View>
      ) : null}
    </View>
  );
}
