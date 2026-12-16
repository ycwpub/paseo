import { useCallback, useEffect, useState } from "react";
import { Text } from "react-native";
import type { LarkChannelBotStatus } from "@getpaseo/protocol/messages";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { useHostFeature } from "@/runtime/host-features";
import { settingsStyles } from "@/styles/settings";
import { LarkPromptSettingsFields } from "./lark-prompt-settings-fields";
import {
  validateLarkPromptVariables,
  type LarkPromptSettings,
} from "./lark-prompt-settings-form-model";

const defaults = (): LarkPromptSettings => ({
  includeCurrentMessage: true,
  includeInvocationContext: true,
  promptVariables: [],
});
export function useLarkBotPromptSettings(
  serverId: string,
  bot: LarkChannelBotStatus | null,
  creating: boolean,
) {
  const supported = useHostFeature(serverId, "larkActiveTaskPromptSettings");
  const [prompt, setPrompt] = useState("");
  const [settings, setSettings] = useState(defaults);
  const reset = useCallback(() => {
    setPrompt("");
    setSettings(defaults());
  }, []);
  useEffect(() => {
    if (creating) return;
    setPrompt(bot?.customPrompt ?? "");
    setSettings({
      includeCurrentMessage: bot?.includeCurrentMessage !== false,
      includeInvocationContext: bot?.includeInvocationContext !== false,
      promptVariables: bot?.promptVariables ?? [],
    });
  }, [bot, creating]);
  const input = useCallback(
    () =>
      supported
        ? {
            customPrompt: prompt,
            ...settings,
            promptVariables: validateLarkPromptVariables(settings.promptVariables),
          }
        : {},
    [prompt, settings, supported],
  );
  return { prompt, setPrompt, settings, setSettings, supported, reset, input };
}
export function LarkBotPromptSettingsFields({
  serverId,
  state,
  disabled,
}: {
  serverId: string;
  state: ReturnType<typeof useLarkBotPromptSettings>;
  disabled: boolean;
}) {
  if (!state.supported)
    return <Text style={settingsStyles.rowHint}>更新宿主后可配置机器人提示词和变量</Text>;
  return (
    <>
      <Field label="自定义提示词" hint="在私聊或 @ 机器人触发时使用，可引用提示词变量。">
        <FormTextInput
          value={state.prompt}
          onChangeText={state.setPrompt}
          multiline
          editable={!disabled}
          accessibilityLabel="自定义提示词"
          testID="lark-bot-custom-prompt"
        />
      </Field>
      <LarkPromptSettingsFields
        serverId={serverId}
        settings={state.settings}
        onChange={state.setSettings}
        disabled={disabled}
      />
    </>
  );
}
