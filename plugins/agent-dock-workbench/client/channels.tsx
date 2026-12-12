import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View, Text, TextInput, Pressable } from "react-native";
import { TextAssistField } from "./text-assist.js";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import {
  channelsStateRpc,
  channelsConfigureRpc,
  channelsDiagnoseRpc,
  channelsPreferencesRpc,
  LarkAgentDockSettingsSchema,
  type ChannelsState,
} from "../shared/channels.js";
import type { z } from "zod";

type Settings = z.infer<typeof LarkAgentDockSettingsSchema>;
type ChannelBot = ChannelsState["bots"][number];
const scopeChoices = [
  { label: "automatic topics", value: undefined },
  { label: "user", value: "user" },
  { label: "chat", value: "chat" },
] as const;
const toggleControls = [
  { label: "Side conversations", section: "sideConversation", field: "enabled" },
  { label: "Group tools", section: "groupTools", field: "enabled" },
  { label: "Group tool sending", section: "groupTools", field: "allowSend" },
  { label: "Tool access gate", section: "access", field: "gateEnabled" },
  { label: "Reaction confirmation", section: "reactionConfirmation", field: "enabled" },
  { label: "Turn synchronization", section: "turnSync", field: "enabled" },
] as const;
type ToggleControl = (typeof toggleControls)[number];

function createStyles(colors: PluginScreenProps["theme"]["colors"]) {
  const button = { padding: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 6 };
  return {
    content: { padding: 20, gap: 14 },
    row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    button,
    input: { ...button, color: colors.foreground },
    jsonInput: { ...button, color: colors.foreground, minHeight: 220 },
    sampleInput: { ...button, color: colors.foreground, minHeight: 100 },
    foreground: { color: colors.foreground },
    title: { color: colors.foreground, fontSize: 22 },
    heading: { color: colors.foreground, fontSize: 18 },
    muted: { color: colors.foregroundMuted },
    error: { color: colors.statusDanger },
  } as const;
}
type PanelStyles = ReturnType<typeof createStyles>;

function parseSettings(text: string): { value: Settings | null; error: string; prefix: string } {
  try {
    const draft = JSON.parse(text);
    const parsed = LarkAgentDockSettingsSchema.safeParse(draft);
    const prefix =
      typeof draft?.sideConversation?.prefix === "string" ? draft.sideConversation.prefix : "/btw";
    return {
      value: parsed.success ? parsed.data : null,
      error: parsed.success ? "" : parsed.error.message,
      prefix,
    };
  } catch (error) {
    return {
      value: null,
      error: error instanceof Error ? error.message : String(error),
      prefix: "",
    };
  }
}

function toggleValue(settings: Settings | null, control: ToggleControl): boolean {
  if (!settings) return false;
  switch (control.section) {
    case "groupTools":
      return settings.groupTools[control.field];
    case "access":
      return settings.access.gateEnabled;
    default:
      return settings[control.section].enabled;
  }
}

function BotRow({
  bot,
  selected,
  disabled,
  select,
  styles,
}: {
  bot: ChannelBot;
  selected: boolean;
  disabled: boolean;
  select: (bot: ChannelBot) => void;
  styles: PanelStyles;
}) {
  const onSelect = useCallback(() => select(bot), [bot, select]);
  const accessibilityState = useMemo(() => ({ selected, disabled }), [selected, disabled]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Select bot ${bot.name ?? bot.id}`}
      accessibilityState={accessibilityState}
      disabled={disabled}
      style={styles.button}
      onPress={onSelect}
    >
      <Text style={styles.foreground}>
        {bot.name ?? bot.id} · {bot.connectionStatus}
        {bot.error ? ` · ${bot.error}` : ""}
      </Text>
    </Pressable>
  );
}

function ScopeRow({
  choice,
  selected,
  disabled,
  change,
  styles,
}: {
  choice: (typeof scopeChoices)[number];
  selected: boolean;
  disabled: boolean;
  change: (value: Settings["sessionScope"]) => void;
  styles: PanelStyles;
}) {
  const onChange = useCallback(() => change(choice.value), [change, choice.value]);
  const accessibilityState = useMemo(() => ({ checked: selected, disabled }), [selected, disabled]);
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={`Session scope: ${choice.label}`}
      accessibilityState={accessibilityState}
      disabled={disabled}
      style={styles.button}
      onPress={onChange}
    >
      <Text style={styles.foreground}>
        {selected ? "Selected: " : ""}
        {choice.label}
      </Text>
    </Pressable>
  );
}

function ToggleRow({
  control,
  enabled,
  disabled,
  change,
  styles,
}: {
  control: ToggleControl;
  enabled: boolean;
  disabled: boolean;
  change: (control: ToggleControl, enabled: boolean) => void;
  styles: PanelStyles;
}) {
  const onChange = useCallback(() => change(control, !enabled), [change, control, enabled]);
  const accessibilityState = useMemo(() => ({ checked: enabled, disabled }), [enabled, disabled]);
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={control.label}
      accessibilityState={accessibilityState}
      disabled={disabled}
      style={styles.button}
      onPress={onChange}
    >
      <Text style={styles.foreground}>
        {control.label}: {enabled ? "on" : "off"}
      </Text>
    </Pressable>
  );
}

function diagnosticRows(records: ChannelsState["diagnostics"]) {
  const rows = new Map<string, { key: string; text: string; count: number }>();
  for (const record of records) {
    const text = JSON.stringify(record);
    const key =
      typeof record.kind === "string" && typeof record.key === "string"
        ? JSON.stringify([record.kind, record.key])
        : text;
    const existing = rows.get(key);
    rows.set(key, { key, text, count: (existing?.count ?? 0) + 1 });
  }
  return Array.from(rows.values());
}

function DiagnosticRow({
  row,
  styles,
}: {
  row: ReturnType<typeof diagnosticRows>[number];
  styles: PanelStyles;
}) {
  return (
    <Text selectable style={styles.foreground}>
      {row.text}
      {row.count > 1 ? ` (${row.count} records)` : ""}
    </Text>
  );
}

export function ChannelsPanel({ theme }: PluginScreenProps) {
  const load = useRpc(channelsStateRpc);
  const configure = useRpc(channelsConfigureRpc);
  const diagnose = useRpc(channelsDiagnoseRpc);
  const preferences = useRpc(channelsPreferencesRpc);
  const [state, setState] = useState<ChannelsState | null>(null);
  const [botId, setBotId] = useState("");
  const [settings, setSettings] = useState("{}");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [pattern, setPattern] = useState("(?:P[01]|timeout|OOM|panic)");
  const [flags, setFlags] = useState("i");
  const [sample, setSample] = useState("");
  const [result, setResult] = useState("");
  const selectedId = useRef("");
  const running = useRef(true);
  const mounted = useRef(false);
  const styles = useMemo(() => createStyles(theme.colors), [theme.colors]);
  const parsedSettings = useMemo(() => parseSettings(settings), [settings]);
  const records = useMemo(() => diagnosticRows(state?.diagnostics ?? []), [state?.diagnostics]);

  const select = useCallback((bot: ChannelBot) => {
    selectedId.current = bot.id;
    setBotId(bot.id);
    setSettings(JSON.stringify(bot.agentDock ?? {}, null, 2));
  }, []);
  const apply = useCallback(
    (value: ChannelsState) => {
      setState(value);
      const selected = value.bots.find((bot) => bot.id === selectedId.current);
      const fallback = value.bots.find((bot) => bot.id === value.activeBotId) ?? value.bots[0];
      if (!selected && fallback) select(fallback);
      if (!selected && !fallback) {
        selectedId.current = "";
        setBotId("");
        setSettings("{}");
      }
    },
    [select],
  );
  const run = useCallback((work: () => Promise<unknown>) => {
    if (running.current || !mounted.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    const execute = async () => {
      try {
        await work();
      } catch (failure) {
        if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure));
      } finally {
        running.current = false;
        if (mounted.current) setBusy(false);
      }
    };
    void execute();
  }, []);

  useEffect(() => {
    mounted.current = true;
    let live = true;
    const initialize = async () => {
      try {
        const value = await load({});
        if (live) {
          apply(value);
          setPattern(value.preferences.pattern);
          setFlags(value.preferences.flags);
          setSample(value.preferences.text);
        }
      } catch (failure) {
        if (live) setError(failure instanceof Error ? failure.message : String(failure));
      } finally {
        if (live) {
          running.current = false;
          setBusy(false);
        }
      }
    };
    void initialize();
    return () => {
      live = false;
      mounted.current = false;
    };
  }, [apply, load]);

  const onRefresh = useCallback(
    () =>
      run(async () => {
        const value = await load({ botId: selectedId.current || undefined });
        if (mounted.current) apply(value);
      }),
    [apply, load, run],
  );
  const onSelect = useCallback(
    (bot: ChannelBot) => {
      if (running.current) return;
      select(bot);
      run(async () => {
        const value = await load({ botId: bot.id });
        if (mounted.current) apply(value);
      });
    },
    [apply, load, run, select],
  );
  const onApply = useCallback(() => {
    if (!state?.available || !botId || !parsedSettings.value) return;
    run(async () => {
      const parsed = LarkAgentDockSettingsSchema.parse(JSON.parse(settings));
      const value = await configure({ botId, settings: parsed });
      if (mounted.current) {
        apply(value);
        if (selectedId.current === botId) setSettings(JSON.stringify(parsed, null, 2));
      }
    });
  }, [apply, botId, configure, parsedSettings.value, run, settings, state?.available]);
  const onScope = useCallback(
    (scope: Settings["sessionScope"]) => {
      if (!parsedSettings.value) return;
      const draft = JSON.parse(settings);
      if (scope === undefined) delete draft.sessionScope;
      else draft.sessionScope = scope;
      setSettings(JSON.stringify(draft, null, 2));
    },
    [parsedSettings.value, settings],
  );
  const onToggle = useCallback(
    (control: ToggleControl, enabled: boolean) => {
      if (!parsedSettings.value) return;
      const draft = JSON.parse(settings);
      draft[control.section] = { ...draft[control.section], [control.field]: enabled };
      setSettings(JSON.stringify(draft, null, 2));
    },
    [parsedSettings.value, settings],
  );
  const onPrefix = useCallback(
    (prefix: string) => {
      // A temporarily empty prefix must remain editable until it is valid again.
      try {
        const draft = JSON.parse(settings);
        if (!draft || typeof draft !== "object" || Array.isArray(draft)) return;
        draft.sideConversation = { ...draft.sideConversation, prefix };
        setSettings(JSON.stringify(draft, null, 2));
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure));
      }
    },
    [settings],
  );
  const onDiagnose = useCallback(
    () =>
      run(async () => {
        const value = await diagnose({ pattern, flags, text: sample });
        if (mounted.current) setResult(JSON.stringify(value, null, 2));
      }),
    [diagnose, flags, pattern, run, sample],
  );
  const onSavePreferences = useCallback(
    () =>
      run(async () => {
        await preferences({ pattern, flags, text: sample });
      }),
    [flags, pattern, preferences, run, sample],
  );
  const controlsDisabled = busy || !state?.available || !botId || !parsedSettings.value;
  const assistContext = useCallback(
    () => ({
      purpose: "Lark regex trigger",
      sampleMessages: sample ? [sample] : [],
      botContext: `Bot: ${botId}; existing flags: ${flags}`,
      variables: [
        "chatName",
        "chatId",
        "botName",
        "ruleName",
        "pattern",
        "senderName",
        "messageTime",
        "messageText",
        "matchedText",
      ],
    }),
    [sample, botId, flags],
  );

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.title}>Lark Channels</Text>
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      {state?.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {state.error}
        </Text>
      ) : null}
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        style={styles.button}
        onPress={onRefresh}
      >
        <Text style={styles.foreground}>{busy ? "Working…" : "Refresh native status"}</Text>
      </Pressable>
      {state?.bots.map((bot) => (
        <BotRow
          key={bot.id}
          bot={bot}
          selected={bot.id === botId}
          disabled={busy}
          select={onSelect}
          styles={styles}
        />
      ))}
      <Text style={styles.foreground}>Bot: {botId || "No native bot selected"}</Text>
      <Text style={styles.heading}>Basic settings</Text>
      <Text style={styles.muted}>
        Changes are staged below. Apply to save through native authority. Automatic topics omits
        sessionScope.
      </Text>
      <View style={styles.row}>
        {scopeChoices.map((choice) => (
          <ScopeRow
            key={choice.label}
            choice={choice}
            selected={parsedSettings.value?.sessionScope === choice.value}
            disabled={controlsDisabled}
            change={onScope}
            styles={styles}
          />
        ))}
      </View>
      {toggleControls.map((control) => (
        <ToggleRow
          key={control.label}
          control={control}
          enabled={toggleValue(parsedSettings.value, control)}
          disabled={controlsDisabled}
          change={onToggle}
          styles={styles}
        />
      ))}
      <TextInput
        accessibilityLabel="Side conversation prefix"
        value={parsedSettings.prefix}
        onChangeText={onPrefix}
        editable={!busy && Boolean(botId)}
        autoCapitalize="none"
        autoCorrect={false}
        style={styles.input}
      />
      <Text style={styles.muted}>
        Native settings JSON: sessionScope (user/chat), sideConversation, regexRules,
        personalReactions, groupTools, access, reactionConfirmation, turnSync, trace. Omit
        sessionScope to preserve automatic topics. Normal and high-risk allowlists are separate. No
        credentials belong here.
      </Text>
      <TextInput
        accessibilityLabel="Native Lark settings JSON"
        multiline
        value={settings}
        onChangeText={setSettings}
        editable={!busy}
        autoCapitalize="none"
        autoCorrect={false}
        style={styles.jsonInput}
      />
      {parsedSettings.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {parsedSettings.error}
        </Text>
      ) : null}
      <Pressable
        accessibilityRole="button"
        disabled={controlsDisabled}
        style={styles.button}
        onPress={onApply}
      >
        <Text style={styles.foreground}>Apply through native authority</Text>
      </Pressable>
      <Text style={styles.heading}>Regex diagnostics</Text>
      <TextAssistField
        label="Regex pattern"
        colors={theme.colors}
        mode="regex_generate"
        resetKey={botId}
        context={assistContext}
        value={pattern}
        onChangeText={setPattern}
        editable={!busy}
        autoCapitalize="none"
        autoCorrect={false}
        style={styles.input}
      />
      <TextInput
        accessibilityLabel="Regex flags"
        value={flags}
        onChangeText={setFlags}
        editable={!busy}
        autoCapitalize="none"
        autoCorrect={false}
        style={styles.input}
      />
      <TextInput
        accessibilityLabel="Regex sample"
        multiline
        value={sample}
        onChangeText={setSample}
        editable={!busy}
        style={styles.sampleInput}
      />
      <View style={styles.row}>
        <Pressable
          accessibilityRole="button"
          disabled={busy || !pattern}
          style={styles.button}
          onPress={onDiagnose}
        >
          <Text style={styles.foreground}>Test bounded match spans</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={busy || !pattern}
          style={styles.button}
          onPress={onSavePreferences}
        >
          <Text style={styles.foreground}>Save diagnostic input</Text>
        </Pressable>
      </View>
      {result ? (
        <Text selectable style={styles.foreground}>
          {result}
        </Text>
      ) : null}
      <Text style={styles.muted}>
        Template variables: chatName, chatId, botName, ruleName, pattern, senderName, messageTime,
        messageText, matchedText. Native hit history and claim outcomes:
      </Text>
      {records.map((row) => (
        <DiagnosticRow key={row.key} row={row} styles={styles} />
      ))}
    </ScrollView>
  );
}
