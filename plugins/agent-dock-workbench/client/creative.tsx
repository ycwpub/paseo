import {
  useCallback,
  useMemo,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  Appearance,
  Image,
  Modal,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  useColorScheme,
} from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useRpc,
  useSubscription,
  type PluginClientContext,
  type PluginScreenProps,
} from "@getpaseo/plugin/client";
import * as rpc from "../shared/creative.js";
import * as nativeUi from "@getpaseo/plugin/client/ui";
import { nativeImageActions, utf8Base64, type NativeCreativeUi } from "./creative-native.js";
import { toCreativeThemeContribution } from "./creative-theme.js";

type PngResult = ReturnType<typeof rpc.traceImageRenderRpc.output.parse>;

const imageActions = nativeImageActions(nativeUi as NativeCreativeUi);

/** One contribution per client/host, independent of the workbench screen lifetime. */
export function contributeCreativeThemes(
  client: Pick<PluginClientContext, "addTheme" | "subscribe"> & {
    applyTheme?: (input: {
      appearance: "light" | "dark" | "system";
      themeId?: string;
    }) => Promise<void>;
  },
  systemAppearance:
    | {
        getColorScheme: () => string | null | undefined;
        addChangeListener: (listener: () => void) => { remove: () => void };
      }
    | undefined = Appearance,
): () => void {
  let active = true,
    revision = -1;
  const registrations = new Map<
    string,
    { fingerprint: string; remove: () => void | Promise<void> }
  >();
  let preferences = "";
  let current: rpc.ThemesState["preferences"] | undefined;
  let applying = Promise.resolve();
  const apply = () => {
    if (!active || !client.applyTheme || !current) return;
    const { mode, lightId, darkId } = current;
    const effective = mode === "system" ? systemAppearance?.getColorScheme() : mode;
    const themeId = effective === "dark" ? darkId : lightId;
    const input = { appearance: mode, ...(themeId ? { themeId } : {}) };
    const fingerprint = JSON.stringify(input);
    if (preferences === fingerprint) return;
    preferences = fingerprint;
    applying = applying
      .then(async () => {
        if (active && preferences === fingerprint) await client.applyTheme?.(input);
        return undefined;
      })
      .catch(() => {
        if (preferences === fingerprint) preferences = "";
      });
  };
  const listener = systemAppearance?.addChangeListener(() => {
    if (current?.mode === "system") apply();
  });
  const subscription = client.subscribe(rpc.themesWatch, {}, (state) => {
    if (!active || state.revision <= revision) return;
    const ids = new Set(state.themes.map((theme) => theme.id));
    for (const [id, registration] of registrations)
      if (!ids.has(id)) {
        void registration.remove();
        registrations.delete(id);
      }
    for (const theme of state.themes) {
      const { id } = theme;
      const contribution = toCreativeThemeContribution(theme),
        fingerprint = JSON.stringify(contribution);
      const existing = registrations.get(id);
      if (existing?.fingerprint === fingerprint) continue;
      if (existing) void existing.remove();
      registrations.set(id, { fingerprint, remove: client.addTheme(contribution) });
    }
    revision = state.revision;
    current = state.preferences;
    apply();
  });
  // The host owns reconnects; a rejected ready promise must not become unhandled.
  void subscription.ready.catch(() => {});
  return () => {
    if (!active) return;
    active = false;
    listener?.remove();
    subscription();
    for (const registration of registrations.values()) void registration.remove();
    registrations.clear();
  };
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  return /^(?:LLM|THEME|VSCODE|TRACE|IMAGE)_[A-Z_]+$/.test(message)
    ? `操作失败：${message}`
    : "操作失败，请检查配置或连接。原始错误内容已隐藏。";
}
interface Ui {
  theme: PluginScreenProps["theme"];
  compact: boolean;
}
const toggleSelection = (values: string[], value: string) =>
  values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
const preferenceLabels = { system: "跟随系统", light: "浅色偏好", dark: "深色偏好" };
function Label({ ui, children }: { ui: Ui; children: ReactNode }) {
  const styleMemo1 = useMemo(() => {
    return { color: ui.theme.colors.foregroundMuted } as const;
  }, [ui]);
  return <Text style={styleMemo1}>{children}</Text>;
}
function Button({
  ui,
  title,
  onPress,
  disabled = false,
  selected = false,
}: {
  ui: Ui;
  title: string;
  onPress: () => void;
  disabled?: boolean;
  selected?: boolean;
}) {
  const styleMemo1 = useMemo(() => {
    return {
      padding: 10,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: selected ? ui.theme.colors.accent : ui.theme.colors.border,
      backgroundColor: ui.theme.colors.surface1,
      opacity: disabled ? 0.5 : 1,
    } as const;
  }, [selected, ui, disabled]);
  const styleMemo2 = useMemo(() => {
    return { color: ui.theme.colors.foreground } as const;
  }, [ui]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      disabled={disabled}
      onPress={onPress}
      style={styleMemo1}
    >
      <Text style={styleMemo2}>{title}</Text>
    </Pressable>
  );
}
function Field({
  ui,
  label,
  value,
  onChange,
  multiline = false,
  secret = false,
  placeholder,
}: {
  ui: Ui;
  label: string;
  value: string;
  onChange: (text: string) => void;
  multiline?: boolean;
  secret?: boolean;
  placeholder?: string;
}) {
  const styleMemo1 = useMemo(() => {
    return { gap: 6 } as const;
  }, []);
  const styleMemo2 = useMemo(() => {
    return {
      color: ui.theme.colors.foreground,
      backgroundColor: ui.theme.colors.surface1,
      borderWidth: 1,
      borderColor: ui.theme.colors.border,
      padding: 10,
      borderRadius: 6,
      minHeight: multiline ? 110 : 42,
      textAlignVertical: "top",
    } as const;
  }, [ui, multiline]);
  return (
    <View style={styleMemo1}>
      <Label ui={ui}>{label}</Label>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        multiline={multiline}
        secureTextEntry={secret}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder={placeholder}
        placeholderTextColor={ui.theme.colors.foregroundMuted}
        style={styleMemo2}
      />
    </View>
  );
}
function Row({ children }: { children: ReactNode }) {
  const styleMemo1 = useMemo(() => {
    return { flexDirection: "row", flexWrap: "wrap", gap: 8 } as const;
  }, []);
  return <View style={styleMemo1}>{children}</View>;
}
function useWork() {
  const [notice, setNotice] = useState("");
  const operation = useMutation({
    mutationFn: async (work: () => Promise<void>) => {
      setNotice("");
      await work();
    },
    onError: (error) => setNotice(safeError(error)),
  });
  return {
    run: (work: () => Promise<void>) => operation.mutate(work),
    busy: operation.isPending,
    notice,
    setNotice,
  };
}

function TabButton({
  tabKey,
  ui,
  name,
  tab,
  setTab,
}: {
  tabKey: string;
  ui: Ui;
  name: string;
  tab: string;
  setTab: Dispatch<SetStateAction<string>>;
}) {
  const select = useCallback(() => setTab(tabKey), [setTab, tabKey]);
  return <Button ui={ui} title={name} selected={tab === tabKey} onPress={select} />;
}

export function CreativePanel(props: PluginScreenProps) {
  const [tab, setTab] = useState("assist");
  const ui = useMemo(
    () => ({ theme: props.theme, compact: props.layout.compact }),
    [props.theme, props.layout.compact],
  );
  let panel = <TracePanel ui={ui} params={props.params} />;
  if (tab === "assist")
    panel = <AssistPanel ui={ui} hostId={props.host.id} params={props.params} />;
  else if (tab === "themes") panel = <ThemesPanel ui={ui} hostId={props.host.id} />;

  const styleMemo1 = useMemo(() => {
    return { flex: 1, backgroundColor: props.theme.colors.surface0 } as const;
  }, [props]);
  const contentContainerStyleMemo2 = useMemo(() => {
    return { padding: ui.compact ? 12 : 24, gap: 16 } as const;
  }, [ui]);
  const styleMemo3 = useMemo(() => {
    return { fontSize: 22, color: props.theme.colors.foreground } as const;
  }, [props]);
  return (
    <ScrollView style={styleMemo1} contentContainerStyle={contentContainerStyleMemo2}>
      <Text style={styleMemo3}>创作与轨迹</Text>
      <Row>
        {[
          ["assist", "文本辅助"],
          ["themes", "主题"],
          ["trace", "轨迹与图片"],
        ].map(([key, name]) => (
          <TabButton key={key} tabKey={key!} ui={ui} name={name!} tab={tab} setTab={setTab} />
        ))}
      </Row>
      {panel}
    </ScrollView>
  );
}

function AssistJob({
  input,
  ui,
  onText,
  onDone,
  onError,
}: {
  input: rpc.AssistInput;
  ui: Ui;
  onText: (text: string) => void;
  onDone: (result: rpc.AssistResult) => void;
  onError: (code: string) => void;
}) {
  const finished = useRef(false);
  const state = useSubscription(rpc.assistStream, input, (event) => {
    if (event.type === "delta") onText(event.text);
    else {
      finished.current = true;
      if (event.type === "done") onDone(event.result);
      else onError(event.code);
    }
  });
  useEffect(() => {
    if (!finished.current && state.status === "error") {
      finished.current = true;
      onError("LLM_CONNECTION_FAILED");
    }
    if (!finished.current && state.status === "closed") {
      finished.current = true;
      onError("LLM_STREAM_ABANDONED");
    }
  }, [state, onError]);
  return <Label ui={ui}>正在生成，取消会释放订阅并中断请求。</Label>;
}

function AssistPanel({
  ui,
  hostId,
  params,
}: {
  ui: Ui;
  hostId: string;
  params: PluginScreenProps["params"];
}) {
  const stateRpc = useRpc(rpc.modelStateRpc),
    save = useRpc(rpc.modelSaveRpc),
    test = useRpc(rpc.modelTestRpc),
    work = useWork();
  const query = useQuery({ queryKey: ["creative-model", hostId], queryFn: () => stateRpc({}) });
  const [format, setFormat] = useState<rpc.Endpoint["format"]>("openai-chat"),
    [baseUrl, setBaseUrl] = useState(""),
    [model, setModel] = useState(""),
    [apiKey, setApiKey] = useState(""),
    [systemPrompt, setSystemPrompt] = useState(""),
    [timeoutMs, setTimeoutMs] = useState("90000"),
    [maxTokens, setMaxTokens] = useState("4096"),
    [auth, setAuth] = useState<"api-key" | "bearer">("api-key");
  const [mode, setMode] = useState<rpc.AssistInput["mode"]>("prompt_optimize"),
    [text, setText] = useState(params.text ?? ""),
    [instruction, setInstruction] = useState(""),
    [context, setContext] = useState("{}"),
    [history, setHistory] = useState<string[]>([]);
  const [job, setJob] = useState<rpc.AssistInput | null>(null),
    [stream, setStream] = useState(""),
    [result, setResult] = useState<rpc.AssistResult | null>(null);
  const cache = useQueryClient();
  const update = useCallback(
    (state: rpc.ModelState) => {
      cache.setQueryData(["creative-model", hostId], state);
    },
    [cache, hostId],
  );
  useEffect(() => {
    if (query.data) {
      const data = query.data;
      setFormat(data.format ?? "openai-chat");
      setBaseUrl(data.baseUrl ?? "");
      setModel(data.model ?? "");
      setSystemPrompt(data.systemPrompt ?? "");
      setTimeoutMs(String(data.timeoutMs ?? 90000));
      setMaxTokens(String(data.maxTokens ?? 4096));
      setAuth(data.auth ?? "api-key");
    }
  }, [query.data]);
  const start = useCallback(
    (action: rpc.AssistInput["action"]) => {
      try {
        const input = rpc.assistSchema.parse({
          mode,
          action,
          text,
          instruction,
          context: JSON.parse(context),
          timeoutMs: Number(timeoutMs),
        });
        work.setNotice("");
        setStream("");
        setResult(null);
        setJob(input);
      } catch {
        work.setNotice("请检查上下文 JSON 和超时时间。");
      }
    },
    [mode, text, instruction, context, timeoutMs, work],
  );

  const styleMemo1 = useMemo(() => {
    return { gap: 14 } as const;
  }, []);
  const onPressMemo2 = useCallback(
    () =>
      work.run(async () => {
        const endpoint = rpc.endpointSchema.parse({
          format,
          baseUrl,
          model,
          apiKey: apiKey || undefined,
          systemPrompt,
          timeoutMs: Number(timeoutMs),
          maxTokens: Number(maxTokens),
          auth,
        });
        update(await save({ action: "save", endpoint }));
        setApiKey("");
        work.setNotice("配置已保存。");
      }),
    [
      work,
      apiKey,
      timeoutMs,
      maxTokens,
      update,
      save,
      setApiKey,
      format,
      baseUrl,
      model,
      systemPrompt,
      auth,
    ],
  );
  const onPressMemo3 = useCallback(
    () =>
      work.run(async () => {
        update(await stateRpc({ discover: true }));
      }),
    [work, update, stateRpc],
  );
  const onPressMemo4 = useCallback(
    () =>
      work.run(async () => {
        const value = await test({});
        work.setNotice(value.ok ? "连接成功。" : `连接失败：${value.code}`);
      }),
    [work, test],
  );
  const onPressMemo5 = useCallback(
    () =>
      work.run(async () => {
        update(await save({ action: "clear" }));
        setApiKey("");
      }),
    [work, update, save, setApiKey],
  );
  const styleMemo6 = useMemo(() => {
    return { color: ui.theme.colors.foreground, fontSize: 18 } as const;
  }, [ui]);
  const onPressMemo7 = useCallback(() => {
    const previous = rpc.popUndo(history);
    if (previous.value !== undefined) setText(previous.value);
    setHistory(previous.history);
  }, [history, setText, setHistory]);
  const onTextMemo8 = useCallback(
    (delta: string) => setStream((current) => current + delta),
    [setStream],
  );
  const onDoneMemo9 = useCallback(
    (value: {
      text: string;
      model: string;
      truncated: boolean;
      pattern?: string;
      flags?: string;
      explanation?: string;
    }) => {
      setResult(value);
      setStream(value.text);
      setJob(null);
    },
    [setResult, setStream, setJob],
  );
  const onErrorMemo10 = useCallback(
    (code: string) => {
      work.setNotice(`生成失败：${code}`);
      setJob(null);
    },
    [work, setJob],
  );
  const onPressMemo11 = useCallback(() => {
    setJob(null);
    work.setNotice("已取消，未修改字段。");
  }, [setJob, work]);
  const styleMemo12 = useMemo(() => {
    return { color: ui.theme.colors.foreground } as const;
  }, [ui]);
  const onPressMemo13 = useCallback(() => {
    if (result == null) return;
    setHistory((current) => rpc.pushUndo(current, text));
    setText(result.pattern ?? result.text);
    setResult(null);
  }, [setHistory, text, setText, result, setResult]);
  return (
    <View style={styleMemo1}>
      <Label ui={ui}>
        模型配置保存在所选宿主，密钥不会回传；留空保留原密钥。未配置时不会自动采用发现的凭证。
      </Label>
      {query.isPending && <Label ui={ui}>正在读取配置…</Label>}
      {query.error && <Label ui={ui}>{safeError(query.error)}</Label>}
      <Row>
        {rpc.formats.map((value) => (
          <ProtocolButton key={value} value={value} ui={ui} format={format} setFormat={setFormat} />
        ))}
      </Row>
      <Field ui={ui} label="模型端点" value={baseUrl} onChange={setBaseUrl} />
      <Field ui={ui} label="模型名称" value={model} onChange={setModel} />
      <Field
        ui={ui}
        label="API 密钥"
        value={apiKey}
        onChange={setApiKey}
        secret
        placeholder={query.data?.apiKeySet ? "已保存；留空保留" : "尚未设置"}
      />
      {format === "anthropic-messages" && (
        <Row>
          {(["api-key", "bearer"] as const).map((value) => (
            <AuthButton key={value} ui={ui} value={value} auth={auth} setAuth={setAuth} />
          ))}
        </Row>
      )}
      <Field ui={ui} label="系统提示词" value={systemPrompt} onChange={setSystemPrompt} multiline />
      <Field ui={ui} label="超时（毫秒，1000–120000）" value={timeoutMs} onChange={setTimeoutMs} />
      <Field ui={ui} label="最大输出 token" value={maxTokens} onChange={setMaxTokens} />
      <Row>
        <Button ui={ui} title="保存模型" disabled={work.busy} onPress={onPressMemo2} />
        <Button ui={ui} title="发现本机配置" disabled={work.busy} onPress={onPressMemo3} />
        <Button
          ui={ui}
          title="测试已保存配置"
          disabled={work.busy || !query.data?.configured}
          onPress={onPressMemo4}
        />
        <Button ui={ui} title="清除已保存配置" disabled={work.busy} onPress={onPressMemo5} />
      </Row>
      {query.data?.diagnostics.map((line, index) => (
        <DiagnosticLabel
          key={`${line}:${query.data?.diagnostics.slice(0, index).filter((entry) => entry === line).length}`}
          ui={ui}
          index={index}
          line={line}
        />
      ))}
      {query.data?.candidates.map((candidate) => (
        <ModelCandidateButton
          key={candidate.id}
          candidate={candidate}
          ui={ui}
          work={work}
          update={update}
          save={save}
        />
      ))}
      <Text style={styleMemo6}>字段辅助</Text>
      <Row>
        {(
          [
            ["prompt_write", "提示词起草"],
            ["prompt_optimize", "提示词优化"],
            ["message_polish", "消息润色"],
            ["title_generate", "标题生成"],
            ["description_polish", "说明润色"],
            ["regex_generate", "正则生成"],
          ] as const
        ).map(([value, name]) => (
          <AssistModeButton
            key={value}
            ui={ui}
            value={value}
            name={name}
            job={job}
            mode={mode}
            setMode={setMode}
          />
        ))}
      </Row>
      <Field ui={ui} label="待编辑字段" value={text} onChange={setText} multiline />
      <Field ui={ui} label="补充要求" value={instruction} onChange={setInstruction} multiline />
      <Field
        ui={ui}
        label="辅助上下文（JSON 对象）"
        value={context}
        onChange={setContext}
        multiline
      />
      <Row>
        {(
          [
            ["write", "起草"],
            ["optimize", "优化"],
            ["concise", "精简"],
            ["structure", "结构化"],
            ["generate", "生成"],
          ] as const
        ).map(([action, name]) => (
          <AssistActionButton
            key={action}
            action={action}
            ui={ui}
            name={name}
            job={job}
            query={query}
            start={start}
          />
        ))}
        <Button
          ui={ui}
          title={`撤销（${history.length}/20）`}
          disabled={!history.length || !!job}
          onPress={onPressMemo7}
        />
      </Row>
      {job && (
        <>
          <AssistJob
            input={job}
            ui={ui}
            onText={onTextMemo8}
            onDone={onDoneMemo9}
            onError={onErrorMemo10}
          />
          <Button ui={ui} title="取消生成" onPress={onPressMemo11} />
        </>
      )}
      {!!stream && (
        <Text selectable style={styleMemo12}>
          {stream}
        </Text>
      )}
      {result && (
        <>
          <Label ui={ui}>
            {result.model}
            {result.truncated ? " · 输出已截断，请勿直接视为完整结果。" : " · 已完成"}
          </Label>
          <Button ui={ui} title="应用到字段" onPress={onPressMemo13} />
          {result.explanation && (
            <Label ui={ui}>
              {result.explanation} · flags: {result.flags}
            </Label>
          )}
        </>
      )}
      {!!work.notice && <Label ui={ui}>{work.notice}</Label>}
    </View>
  );
}

function ThemesPanel({ ui, hostId }: { ui: Ui; hostId: string }) {
  const load = useRpc(rpc.themesStateRpc),
    save = useRpc(rpc.themeSaveRpc),
    remove = useRpc(rpc.themeDeleteRpc),
    preferences = useRpc(rpc.themePreferencesRpc),
    pack = useRpc(rpc.themeExportRpc),
    unpack = useRpc(rpc.themeImportRpc),
    vscode = useRpc(rpc.vscodeImportRpc),
    generate = useRpc(rpc.themeGenerateRpc);
  const query = useQuery({ queryKey: ["creative-themes", hostId], queryFn: () => load({}) }),
    cache = useQueryClient(),
    work = useWork();
  const [editing, setEditing] = useState<rpc.ThemeInput>({ name: "新主题", appearance: "dark" }),
    [palette, setPalette] = useState("{}"),
    [tokens, setTokens] = useState("{}"),
    [content, setContent] = useState(""),
    [source, setSource] = useState(""),
    [jsonText, setJsonText] = useState(""),
    [fileBase64, setFileBase64] = useState(""),
    [prompt, setPrompt] = useState(""),
    [preview, setPreview] = useState<rpc.CreativeTheme | null>(null),
    [deleteId, setDeleteId] = useState<string | null>(null);
  const scheme = useColorScheme();
  const watch = useSubscription(rpc.themesWatch, {}, (state) => {
    cache.setQueryData<rpc.ThemesState>(["creative-themes", hostId], (current) =>
      !current || state.revision > current.revision ? state : current,
    );
  });
  const state = query.data;
  const select = useCallback((theme: rpc.CreativeTheme) => {
    setEditing({
      id: theme.id,
      name: theme.name,
      description: theme.description,
      appearance: theme.appearance,
      source: theme.source,
    });
    setPalette(JSON.stringify(theme.colors, null, 2));
    setTokens("{}");
    setPreview(theme);
  }, []);
  const refreshed = useCallback(async () => {
    cache.setQueryData(["creative-themes", hostId], await load({}));
  }, [cache, hostId, load]);
  const preference = state?.preferences;
  let effectiveAppearance = preference?.mode ?? "dark";
  if (effectiveAppearance === "system") effectiveAppearance = scheme === "dark" ? "dark" : "light";
  const preferred = state?.themes.find(
    (theme) =>
      theme.id === (effectiveAppearance === "dark" ? preference?.darkId : preference?.lightId),
  );

  const styleMemo1 = useMemo(() => {
    return { gap: 14 } as const;
  }, []);
  const styleMemo2 = useMemo(() => {
    if (preferred == null) return undefined;
    return {
      padding: 12,
      backgroundColor: preferred.colors.background,
      color: preferred.colors.foreground,
    } as const;
  }, [preferred]);
  const onPressMemo3 = useCallback(() => {
    setEditing({ name: "新主题", appearance: "dark", source: "custom" });
    setPalette("{}");
    setTokens("{}");
    setPreview(null);
  }, [setEditing, setPalette, setTokens, setPreview]);
  const onChangeMemo4 = useCallback(
    (name: string) => setEditing((current) => ({ ...current, name })),
    [setEditing],
  );
  const onChangeMemo5 = useCallback(
    (description: string) => setEditing((current) => ({ ...current, description })),
    [setEditing],
  );
  const onPressMemo6 = useCallback(
    () =>
      work.run(async () => {
        const saved = await save(
          rpc.themeInputSchema.parse({
            ...editing,
            colors: JSON.parse(palette),
            tokens: JSON.parse(tokens),
          }),
        );
        select(saved);
        await refreshed();
        work.setNotice(`已保存并注册，修正 ${saved.adjustments.length} 项。`);
      }),
    [work, save, editing, palette, tokens, select, refreshed],
  );
  const styleMemo7 = useMemo(() => {
    if (preview == null) return undefined;
    return { gap: 6, padding: 12, backgroundColor: preview.colors.background } as const;
  }, [preview]);
  const styleMemo8 = useMemo(() => {
    if (preview == null) return undefined;
    return { color: preview.colors.foreground } as const;
  }, [preview]);
  const styleMemo9 = useMemo(() => {
    if (preview == null) return undefined;
    return { color: preview.colors.mutedForeground } as const;
  }, [preview]);
  const onPressMemo10 = useCallback(
    () =>
      work.run(async () => {
        setContent((await pack({})).content);
      }),
    [work, setContent, pack],
  );
  const onPressMemo11 = useCallback(
    () =>
      work.run(async () => {
        cache.setQueryData(["creative-themes", hostId], await unpack({ content }));
      }),
    [work, cache, hostId, unpack, content],
  );
  const onPressMemo12 = useCallback(
    () =>
      work.run(async () => {
        const values = await vscode({
          source: source || undefined,
          jsonText: jsonText || undefined,
          fileBase64: fileBase64 || undefined,
          previewOnly: true,
        });
        if (values[0]) select(values[0]);
        work.setNotice(`包含 ${values.length} 个变体；导入将保存全部变体。`);
      }),
    [work, vscode, source, jsonText, fileBase64, select],
  );
  const onPressMemo13 = useCallback(
    () =>
      work.run(async () => {
        await vscode({
          source: source || undefined,
          jsonText: jsonText || undefined,
          fileBase64: fileBase64 || undefined,
          previewOnly: false,
        });
        await refreshed();
      }),
    [work, vscode, source, jsonText, fileBase64, refreshed],
  );
  const onPressMemo14 = useCallback(
    () =>
      work.run(async () => {
        select(await generate({ prompt, appearance: editing.appearance, save: false }));
      }),
    [work, select, generate, editing, prompt],
  );
  return (
    <View style={styleMemo1}>
      <Label ui={ui}>
        已保存和导入的主题通过宿主主题注册器显示在「设置 →
        外观」，所有连接到此宿主的客户端订阅更新并自动应用宿主偏好；跟随系统会选择对应的浅色或深色主题。旧版宿主不支持自动应用时仍可在外观设置中选择。
      </Label>
      <Label ui={ui}>
        修订：{state?.revision ?? "读取中"} · 订阅：{watch.status}
      </Label>
      {query.error && <Label ui={ui}>{safeError(query.error)}</Label>}
      <Row>
        {(["system", "light", "dark"] as const).map((mode) => (
          <ThemePreferenceButton
            key={mode}
            ui={ui}
            mode={mode}
            preference={preference}
            work={work}
            cache={cache}
            hostId={hostId}
            preferences={preferences}
          />
        ))}
      </Row>
      {preferred && <Text style={styleMemo2}>宿主偏好预览：{preferred.name}</Text>}
      {state?.themes.map((theme) => (
        <SavedThemeRow
          key={theme.id}
          theme={theme}
          ui={ui}
          select={select}
          work={work}
          cache={cache}
          hostId={hostId}
          preferences={preferences}
          preference={preference}
          setDeleteId={setDeleteId}
          deleteId={deleteId}
          remove={remove}
          editing={editing}
          setEditing={setEditing}
          setPalette={setPalette}
          setTokens={setTokens}
          setPreview={setPreview}
        />
      ))}
      <Button ui={ui} title="新建主题" onPress={onPressMemo3} />
      <Field ui={ui} label="主题名称" value={editing.name} onChange={onChangeMemo4} />
      <Field
        ui={ui}
        label="主题说明"
        value={editing.description ?? ""}
        onChange={onChangeMemo5}
        multiline
      />
      <Row>
        {(["light", "dark"] as const).map((appearance) => (
          <ThemeAppearanceButton
            key={appearance}
            ui={ui}
            appearance={appearance}
            editing={editing}
            setEditing={setEditing}
          />
        ))}
      </Row>
      <Field
        ui={ui}
        label="Paseo 调色板 JSON（六位十六进制颜色）"
        value={palette}
        onChange={setPalette}
        multiline
      />
      <Field
        ui={ui}
        label="语义 token 覆盖 JSON（空对象保留未修改项）"
        value={tokens}
        onChange={setTokens}
        multiline
      />
      <Label ui={ui}>{rpc.semanticKeys.join("、")}</Label>
      <Button ui={ui} title="保存主题并校正对比度" disabled={work.busy} onPress={onPressMemo6} />
      {preview && (
        <View style={styleMemo7}>
          <Text style={styleMemo8}>主题预览：{preview.name}</Text>
          <Text style={styleMemo9}>次要文字与侧栏、面板、输入框使用宿主语义调色板。</Text>
          {preview.adjustments.map((fix, index) => (
            <ThemeAdjustmentLabel key={fix.key} index={index} preview={preview} fix={fix} />
          ))}
        </View>
      )}
      <Field
        ui={ui}
        label="主题包 JSON（导入与导出）"
        value={content}
        onChange={setContent}
        multiline
      />
      <Row>
        <Button ui={ui} title="导出全部主题" disabled={work.busy} onPress={onPressMemo10} />
        <Button
          ui={ui}
          title="合并导入主题包"
          disabled={work.busy || !content}
          onPress={onPressMemo11}
        />
      </Row>
      <Field
        ui={ui}
        label="VS Code JSONC 或 VSIX 文件路径（宿主本地）"
        value={source}
        onChange={setSource}
      />
      <Field
        ui={ui}
        label="或粘贴 VS Code JSONC"
        value={jsonText}
        onChange={setJsonText}
        multiline
      />
      <Field
        ui={ui}
        label="或粘贴 VSIX Base64"
        value={fileBase64}
        onChange={setFileBase64}
        multiline
      />
      <Row>
        <Button ui={ui} title="预览 VS Code 主题" disabled={work.busy} onPress={onPressMemo12} />
        <Button
          ui={ui}
          title="导入 VS Code 全部变体"
          disabled={work.busy}
          onPress={onPressMemo13}
        />
      </Row>
      <Field ui={ui} label="AI 主题描述" value={prompt} onChange={setPrompt} multiline />
      <Button
        ui={ui}
        title="生成主题草稿"
        disabled={work.busy || !prompt}
        onPress={onPressMemo14}
      />
      {!!work.notice && <Label ui={ui}>{work.notice}</Label>}
    </View>
  );
}

function TracePanel({ ui, params }: { ui: Ui; params: PluginScreenProps["params"] }) {
  const exportRpc = useRpc(rpc.traceExportRpc),
    imageRpc = useRpc(rpc.traceImageRpc),
    renderRpc = useRpc(rpc.traceImageRenderRpc),
    shareRpc = useRpc(rpc.traceShareRpc),
    deleteShareRpc = useRpc(rpc.traceShareDeleteRpc),
    work = useWork();
  const [agentId, setAgentId] = useState(params.agentId ?? ""),
    [turnId, setTurnId] = useState(params.turnId ?? ""),
    [format, setFormat] = useState<"md" | "json">("md"),
    [lang, setLang] = useState<"zh" | "en">("zh"),
    [exportScope, setExportScope] = useState<"session" | "turn">(
      params.turnId ? "turn" : "session",
    ),
    [rules, setRules] = useState<(typeof rpc.redactionRules)[number][]>([...rpc.redactionRules]),
    [raw, setRaw] = useState(false),
    [confirmRaw, setConfirmRaw] = useState(false);
  const [trace, setTrace] = useState<Awaited<ReturnType<typeof exportRpc>> | null>(null),
    [image, setImage] = useState<Awaited<ReturnType<typeof imageRpc>> | null>(null),
    [png, setPng] = useState<Awaited<ReturnType<typeof renderRpc>> | null>(null);
  const [scope, setScope] = useState<"with_prompt" | "reply_only" | "multiple">("with_prompt"),
    [detail, setDetail] = useState<"messages_only" | "compact" | "expanded">("messages_only"),
    [includeActivities, setIncludeActivities] = useState(false),
    [maskPaths, setMaskPaths] = useState(true),
    [maskIps, setMaskIps] = useState(true),
    [selectedIds, setSelectedIds] = useState<string[]>([]),
    [maskedIds, setMaskedIds] = useState<string[]>([]),
    [maskedBlockKeys, setMaskedBlockKeys] = useState<string[]>([]),
    [title, setTitle] = useState("会话分享"),
    [width, setWidth] = useState("960"),
    [appearance, setAppearance] = useState<"light" | "dark">("light"),
    [hideSender, setHideSender] = useState(false),
    [showFooter, setShowFooter] = useState(true);
  const [confirmedShare, setConfirmedShare] = useState(false);
  const [share, setShare] = useState<Awaited<ReturnType<typeof shareRpc>> | null>(null);
  const [confirmDeleteShare, setConfirmDeleteShare] = useState(false);
  const imageVersion = useRef(0),
    exportVersion = useRef(0);
  useEffect(() => {
    imageVersion.current++;
    setPng(null);
    setConfirmedShare(false);
  }, [
    agentId,
    turnId,
    scope,
    detail,
    includeActivities,
    maskPaths,
    maskIps,
    selectedIds,
    maskedIds,
    maskedBlockKeys,
    title,
    width,
    appearance,
    hideSender,
    showFooter,
  ]);
  useEffect(() => {
    exportVersion.current++;
    setTrace(null);
    setConfirmRaw(false);
  }, [agentId, turnId, format, lang, exportScope, rules, raw]);
  const options = useCallback(
    () => ({
      turnId: turnId || undefined,
      scope,
      detail,
      includeActivities,
      maskPaths,
      maskIps,
      selectedIds,
      maskedIds,
      maskedBlockKeys,
    }),
    [
      turnId,
      scope,
      detail,
      includeActivities,
      maskPaths,
      maskIps,
      selectedIds,
      maskedIds,
      maskedBlockKeys,
    ],
  );
  const reset = useCallback(() => {
    setImage(null);
    setPng(null);
    setTrace(null);
    setSelectedIds([]);
    setMaskedIds([]);
    setMaskedBlockKeys([]);
    setConfirmRaw(false);
  }, []);

  const styleMemo1 = useMemo(() => {
    return { gap: 14 } as const;
  }, []);
  const onChangeMemo2 = useCallback(
    (value: string) => {
      setAgentId(value);
      setTurnId("");
      reset();
    },
    [setAgentId, reset],
  );
  const onChangeMemo3 = useCallback(
    (value: string) => {
      setTurnId(value);
      setExportScope(value ? "turn" : "session");
      reset();
    },
    [setTurnId, reset],
  );
  const onPressMemo4 = useCallback(() => {
    setRaw(!raw);
    setConfirmRaw(false);
    setTrace(null);
  }, [setRaw, raw, setConfirmRaw, setTrace]);
  const onPressMemo5 = useCallback(() => setConfirmRaw(!confirmRaw), [setConfirmRaw, confirmRaw]);
  const onPressMemo6 = useCallback(
    () =>
      work.run(async () => {
        const version = exportVersion.current;
        const result = await exportRpc({
          agentId,
          turnId: exportScope === "turn" ? turnId : undefined,
          scope: exportScope,
          lang,
          format,
          raw,
          confirmRaw,
          rules,
        });
        if (version === exportVersion.current) setTrace(result);
      }),
    [work, setTrace, exportRpc, turnId, agentId, format, raw, confirmRaw, rules, exportScope, lang],
  );
  const styleMemo7 = useMemo(() => {
    return { color: ui.theme.colors.foreground } as const;
  }, [ui]);
  const styleMemo8 = useMemo(() => {
    return { color: ui.theme.colors.foreground, fontSize: 18 } as const;
  }, [ui]);
  const onPressMemo9 = useCallback(() => {
    setIncludeActivities(!includeActivities);
    setPng(null);
  }, [setIncludeActivities, includeActivities, setPng]);
  const onPressMemo10 = useCallback(() => {
    setMaskPaths(!maskPaths);
    setPng(null);
  }, [setMaskPaths, maskPaths, setPng]);
  const onPressMemo11 = useCallback(() => {
    setMaskIps(!maskIps);
    setPng(null);
  }, [setMaskIps, maskIps, setPng]);
  const onPressMemo12 = useCallback(
    () =>
      work.run(async () => {
        const version = imageVersion.current;
        const result = await imageRpc({ agentId, options: { ...options(), selectedIds: [] } });
        if (version === imageVersion.current) {
          setImage(result);
          setPng(null);
        }
      }),
    [work, setImage, imageRpc, options, setPng, agentId],
  );
  const onPressMemo13 = useCallback(() => {
    setSelectedIds([]);
    setMaskedIds([]);
    setPng(null);
  }, [setSelectedIds, setMaskedIds, setPng]);
  const onPressMemo14 = useCallback(() => setHideSender(!hideSender), [setHideSender, hideSender]);
  const onPressMemo15 = useCallback(() => setShowFooter(!showFooter), [setShowFooter, showFooter]);
  const onPressMemo16 = useCallback(
    () =>
      work.run(async () => {
        const version = imageVersion.current;
        const result = await renderRpc({
          agentId,
          options: options(),
          style: rpc.imageStyleSchema.parse({
            title,
            width: Number(width),
            appearance,
            hideSender,
            showFooter,
          }),
        });
        if (version === imageVersion.current) setPng(result);
      }),
    [work, setPng, renderRpc, options, width, agentId, title, appearance, hideSender, showFooter],
  );
  const onPressMemo19 = useCallback(() => {
    if (png == null) return;
    return work.run(async () => {
      await imageActions.copy(png.pngBase64);
      work.setNotice("图片已复制。");
    });
  }, [work, png]);
  const onPressMemo20 = useCallback(() => {
    if (png == null) return;
    return work.run(() =>
      imageActions.save({ filename: png.filename, mimeType: "image/png", base64: png.pngBase64 }),
    );
  }, [work, png]);
  const onPressMemo21 = useCallback(
    () => setConfirmedShare(!confirmedShare),
    [setConfirmedShare, confirmedShare],
  );
  const onPressMemo22 = useCallback(() => {
    if (png == null) return;
    return work.run(async () => {
      setShare(
        await shareRpc({
          agentId,
          snapshotMaxSequence: png.snapshotMaxSequence,
          options: options(),
          style: rpc.imageStyleSchema.parse({
            title,
            width: Number(width),
            appearance,
            hideSender,
            showFooter,
          }),
          confirmed: true,
        }),
      );
      setConfirmedShare(false);
    });
  }, [
    work,
    setShare,
    shareRpc,
    png,
    options,
    width,
    setConfirmedShare,
    agentId,
    title,
    appearance,
    hideSender,
    showFooter,
  ]);
  const styleMemo23 = useMemo(() => {
    return { color: ui.theme.colors.foreground } as const;
  }, [ui]);
  const onPressMemo24 = useCallback(() => setConfirmDeleteShare(true), [setConfirmDeleteShare]);
  const onPressMemo25 = useCallback(() => {
    if (share == null) return;
    return work.run(async () => {
      const result = await deleteShareRpc({ shareId: share.shareId, confirmed: true });
      if (result.deleted) setShare(null);
      setConfirmDeleteShare(false);
    });
  }, [work, deleteShareRpc, share, setShare, setConfirmDeleteShare]);
  const onPressMemo26 = useCallback(() => setConfirmDeleteShare(false), [setConfirmDeleteShare]);
  return (
    <View style={styleMemo1}>
      <Label ui={ui}>
        通过当前宿主的原生 timeline SDK 获取会话，导出固定快照上界。缺失的原始 prompt、provider raw
        或 token 数据会明确报告，不会补造。
      </Label>
      <TraceNavigation
        ui={ui}
        work={work}
        agentId={agentId}
        turnId={turnId}
        selectAgent={onChangeMemo2}
        selectTurn={onChangeMemo3}
        exportScope={exportScope}
        setExportScope={setExportScope}
        lang={lang}
        setLang={setLang}
      />
      <Row>
        {(["md", "json"] as const).map((value) => (
          <TraceFormatButton
            key={value}
            ui={ui}
            value={value}
            format={format}
            setFormat={setFormat}
          />
        ))}
        <Button ui={ui} title={raw ? "原始模式：开启" : "原始模式：关闭"} onPress={onPressMemo4} />
      </Row>
      <Row>
        {rpc.redactionRules.map((rule) => (
          <RedactionRuleButton
            key={rule}
            ui={ui}
            rule={rule}
            rules={rules}
            raw={raw}
            setRules={setRules}
          />
        ))}
      </Row>
      {raw && (
        <>
          <Label ui={ui}>原始模式不执行密钥脱敏，可能包含身份凭证，不适合公开分享。</Label>
          <Button
            ui={ui}
            title={confirmRaw ? "已确认敏感信息风险" : "确认知悉敏感信息风险"}
            selected={confirmRaw}
            onPress={onPressMemo5}
          />
        </>
      )}
      <Button
        ui={ui}
        title="导出轨迹"
        disabled={traceExportDisabled(work.busy, agentId, exportScope, turnId, raw, confirmRaw)}
        onPress={onPressMemo6}
      />
      {trace && (
        <>
          <Label ui={ui}>
            {trace.filename} · 快照 {trace.snapshotMaxSequence} · 脱敏 {trace.redactionCount} ·{" "}
            {JSON.stringify(trace.countsByRule)}
          </Label>
          <Label ui={ui}>{trace.warning}</Label>
          <TraceFilePath ui={ui} path={trace.path} />
          <TraceDownload ui={ui} work={work} trace={trace} />
          {trace.gaps.map((gap, index) => (
            <TraceGapLabel key={gap} ui={ui} index={index} gap={gap} />
          ))}
          {format === "md" ? (
            <nativeUi.Markdown>{trace.content}</nativeUi.Markdown>
          ) : (
            <Text selectable style={styleMemo7}>
              {trace.content}
            </Text>
          )}
        </>
      )}
      <Text style={styleMemo8}>图片作者工具</Text>
      <Row>
        {(
          [
            ["with_prompt", "包含问题"],
            ["reply_only", "仅回复"],
            ["multiple", "多段选择"],
          ] as const
        ).map(([value, name]) => (
          <ImageScopeButton
            key={value}
            value={value}
            ui={ui}
            name={name}
            scope={scope}
            setScope={setScope}
            setPng={setPng}
          />
        ))}
      </Row>
      <Row>
        {(
          [
            ["messages_only", "仅消息"],
            ["compact", "紧凑活动"],
            ["expanded", "完整活动"],
          ] as const
        ).map(([value, name]) => (
          <ImageDetailButton
            key={value}
            value={value}
            ui={ui}
            name={name}
            detail={detail}
            setDetail={setDetail}
            setPng={setPng}
          />
        ))}
      </Row>
      <Row>
        <Button
          ui={ui}
          title="附带所选轮次活动"
          selected={includeActivities}
          onPress={onPressMemo9}
        />
        <Button ui={ui} title="遮盖文件路径" selected={maskPaths} onPress={onPressMemo10} />
        <Button ui={ui} title="遮盖 IP" selected={maskIps} onPress={onPressMemo11} />
      </Row>
      <Button
        ui={ui}
        title="读取图片候选记录"
        disabled={work.busy || !agentId}
        onPress={onPressMemo12}
      />
      {image && (
        <>
          <Label ui={ui}>
            {image.warning} · 快照 {image.snapshotMaxSequence}
          </Label>
          <Button ui={ui} title="清除选择（导出当前范围全部）" onPress={onPressMemo13} />
          {image.entries.map((entry) => (
            <ImageEntryRow
              key={entry.id}
              entry={entry}
              selectedIds={selectedIds}
              ui={ui}
              maskedIds={maskedIds}
              maskedBlockKeys={maskedBlockKeys}
              setMaskedBlockKeys={setMaskedBlockKeys}
              toggle={toggleSelection}
              setSelectedIds={setSelectedIds}
              setPng={setPng}
              setMaskedIds={setMaskedIds}
            />
          ))}
        </>
      )}
      <Field ui={ui} label="图片标题" value={title} onChange={setTitle} />
      <Field ui={ui} label="图片宽度（480–1600）" value={width} onChange={setWidth} />
      <Row>
        {(["light", "dark"] as const).map((value) => (
          <ImageAppearanceButton
            key={value}
            ui={ui}
            value={value}
            appearance={appearance}
            setAppearance={setAppearance}
          />
        ))}
        <Button ui={ui} title="隐藏发送者" selected={hideSender} onPress={onPressMemo14} />
        <Button ui={ui} title="显示页脚" selected={showFooter} onPress={onPressMemo15} />
      </Row>
      <Button
        ui={ui}
        title="生成 PNG 并保存到宿主"
        disabled={work.busy || !agentId}
        onPress={onPressMemo16}
      />
      {png && (
        <>
          <Label ui={ui}>{png.warning}</Label>
          <Label ui={ui}>
            已保存：{png.path} · {png.width} × {png.height}
          </Label>
          <PngPreview key={png.filename} ui={ui} png={png} />
          <Row>
            <Button
              ui={ui}
              title="复制 PNG 图片"
              disabled={work.busy || !imageActions.canCopy}
              onPress={onPressMemo19}
            />
            <Button
              ui={ui}
              title="下载 PNG 图片"
              disabled={work.busy || !imageActions.canSave}
              onPress={onPressMemo20}
            />
          </Row>
          <ImageCapabilities ui={ui} />
          <Label ui={ui}>
            公开链接可被获得链接的人访问。请复核上方 PNG 和所有选中内容，确认后才创建链接。
          </Label>
          <Button
            ui={ui}
            title={confirmedShare ? "已确认公开分享内容" : "确认已复核脱敏内容"}
            selected={confirmedShare}
            onPress={onPressMemo21}
          />
          <Button
            ui={ui}
            title="创建公开分享链接"
            disabled={work.busy || !confirmedShare}
            onPress={onPressMemo22}
          />
        </>
      )}
      {share && (
        <>
          <Text selectable style={styleMemo23}>
            {share.url}
          </Text>
          <Button ui={ui} title="准备撤销公开分享" onPress={onPressMemo24} />
          {confirmDeleteShare && (
            <Row>
              <Button
                ui={ui}
                title="确认撤销公开链接"
                disabled={work.busy}
                onPress={onPressMemo25}
              />
              <Button ui={ui} title="取消撤销" onPress={onPressMemo26} />
            </Row>
          )}
        </>
      )}
      <Notice ui={ui} text={work.notice} />
    </View>
  );
}

function traceExportDisabled(
  busy: boolean,
  agentId: string,
  scope: string,
  turnId: string,
  raw: boolean,
  confirmed: boolean,
) {
  return busy || !agentId || (scope === "turn" && !turnId) || (raw && !confirmed);
}

function TraceNavigation({
  ui,
  work,
  agentId,
  turnId,
  selectAgent,
  selectTurn,
  exportScope,
  setExportScope,
  lang,
  setLang,
}: {
  ui: Ui;
  work: ReturnType<typeof useWork>;
  agentId: string;
  turnId: string;
  selectAgent: (value: string) => void;
  selectTurn: (value: string) => void;
  exportScope: "session" | "turn";
  setExportScope: Dispatch<SetStateAction<"session" | "turn">>;
  lang: "zh" | "en";
  setLang: Dispatch<SetStateAction<"zh" | "en">>;
}) {
  const sessionsRpc = useRpc(rpc.traceSessionsRpc),
    turnsRpc = useRpc(rpc.traceTurnsRpc);
  const [sessions, setSessions] = useState<Awaited<ReturnType<typeof sessionsRpc>> | null>(null);
  const [turns, setTurns] = useState<Awaited<ReturnType<typeof turnsRpc>> | null>(null);
  const generation = useRef(0);
  useEffect(() => {
    setTurns(null);
    generation.current++;
  }, [agentId]);
  const readSessions = useCallback(
    () => work.run(async () => setSessions(await sessionsRpc({}))),
    [work, sessionsRpc],
  );
  const moreSessions = useCallback(
    () =>
      work.run(async () => {
        if (!sessions?.nextCursor) return;
        const next = await sessionsRpc({ cursor: sessions.nextCursor });
        setSessions({ ...next, sessions: [...sessions.sessions, ...next.sessions] });
      }),
    [work, sessions, sessionsRpc],
  );
  const readTurns = useCallback(
    () =>
      work.run(async () => {
        const version = generation.current;
        const result = await turnsRpc({ agentId });
        if (version === generation.current) setTurns(result);
      }),
    [work, turnsRpc, agentId],
  );
  return (
    <>
      <Field ui={ui} label="会话 Agent ID" value={agentId} onChange={selectAgent} />
      <Row>
        <Button ui={ui} title="读取会话列表" disabled={work.busy} onPress={readSessions} />
        {sessions?.nextCursor && (
          <Button ui={ui} title="更多会话" disabled={work.busy} onPress={moreSessions} />
        )}
        <Button ui={ui} title="读取轮次列表" disabled={work.busy || !agentId} onPress={readTurns} />
      </Row>
      {sessions?.sessions.map((session) => (
        <TraceChoice
          key={session.agentId}
          ui={ui}
          title={`会话 ${session.title}`}
          value={session.agentId}
          current={agentId}
          onChange={selectAgent}
        />
      ))}
      {turns?.turns.map((turn) => (
        <TraceChoice
          key={turn.turnId}
          ui={ui}
          title={`轮次 ${turn.turnId}: ${turn.prompt}`}
          value={turn.turnId}
          current={turnId}
          onChange={selectTurn}
        />
      ))}
      <Field ui={ui} label="轮次 ID（空为整个会话）" value={turnId} onChange={selectTurn} />
      <Row>
        <TraceChoice
          ui={ui}
          title="导出整个会话"
          value="session"
          current={exportScope}
          onChange={setExportScope}
        />
        <TraceChoice
          ui={ui}
          title="导出所选轮次"
          value="turn"
          current={exportScope}
          onChange={setExportScope}
        />
        <TraceChoice ui={ui} title="中文导出" value="zh" current={lang} onChange={setLang} />
        <TraceChoice ui={ui} title="English Export" value="en" current={lang} onChange={setLang} />
      </Row>
    </>
  );
}
function TraceChoice<T extends string>({
  ui,
  title,
  value,
  current,
  onChange,
}: {
  ui: Ui;
  title: string;
  value: T;
  current: T;
  onChange: (value: T) => void;
}) {
  const choose = useCallback(() => onChange(value), [onChange, value]);
  return <Button ui={ui} title={title} selected={current === value} onPress={choose} />;
}
function TraceDownload({
  ui,
  work,
  trace,
}: {
  ui: Ui;
  work: ReturnType<typeof useWork>;
  trace: ReturnType<typeof rpc.traceResultSchema.parse>;
}) {
  const download = useCallback(
    () =>
      work.run(() =>
        imageActions.save({
          filename: trace.filename,
          mimeType: trace.contentType,
          base64: utf8Base64(trace.content),
        }),
      ),
    [work, trace],
  );
  return (
    <Button
      ui={ui}
      title="下载轨迹文件"
      disabled={work.busy || !imageActions.canSave}
      onPress={download}
    />
  );
}

function PngPreview({ ui, png }: { ui: Ui; png: PngResult }) {
  const [zoom, setZoom] = useState<"fit" | number>("fit");
  const [fullscreen, setFullscreen] = useState(false);
  const [viewport, setViewport] = useState(640);
  const source = useMemo(
    () => ({ uri: `data:image/png;base64,${png.pngBase64}` }),
    [png.pngBase64],
  );
  const zoomIn = useCallback(
    () => setZoom((value) => Math.min(4, (value === "fit" ? 1 : value) + 0.25)),
    [],
  );
  const zoomOut = useCallback(
    () => setZoom((value) => Math.max(0.25, (value === "fit" ? 1 : value) - 0.25)),
    [],
  );
  const fit = useCallback(() => setZoom("fit"), []);
  const open = useCallback(() => setFullscreen(true), []);
  const close = useCallback(() => setFullscreen(false), []);
  const measure = useCallback((event: { nativeEvent: { layout: { width: number } } }) => {
    if (event.nativeEvent.layout.width > 0) setViewport(event.nativeEvent.layout.width);
  }, []);
  const imageStyle = useMemo(() => {
    const width = zoom === "fit" ? Math.min(png.width, viewport) : png.width * zoom;
    return { width, height: (width * png.height) / png.width };
  }, [png.width, png.height, viewport, zoom]);
  const containerStyle = useMemo(
    () => ({ maxHeight: fullscreen ? undefined : 600, flex: fullscreen ? 1 : undefined }),
    [fullscreen],
  );
  const modalStyle = useMemo(
    () => ({ flex: 1, padding: 16, gap: 12, backgroundColor: ui.theme.colors.surface0 }),
    [ui],
  );
  const label = zoom === "fit" ? "适应" : `${Math.round(zoom * 100)}%`;
  const controls = (
    <Row>
      <Button ui={ui} title="缩小预览" onPress={zoomOut} disabled={zoom === 0.25} />
      <Label ui={ui}>{label}</Label>
      <Button ui={ui} title="放大预览" onPress={zoomIn} disabled={zoom === 4} />
      <Button ui={ui} title="适应预览" onPress={fit} selected={zoom === "fit"} />
      <Button
        ui={ui}
        title={fullscreen ? "关闭全屏预览" : "全屏查看图片"}
        onPress={fullscreen ? close : open}
      />
    </Row>
  );
  const preview = (
    <View onLayout={measure} style={containerStyle}>
      <ScrollView horizontal>
        <ScrollView>
          <Image
            accessibilityLabel={fullscreen ? "全屏轨迹图片预览" : "轨迹图片预览"}
            source={source}
            resizeMode="contain"
            style={imageStyle}
          />
        </ScrollView>
      </ScrollView>
    </View>
  );
  return (
    <>
      {!fullscreen && (
        <>
          {controls}
          {preview}
        </>
      )}
      <Modal
        visible={fullscreen}
        onRequestClose={close}
        animationType="fade"
        presentationStyle="fullScreen"
      >
        <View style={modalStyle}>
          {controls}
          {preview}
        </View>
      </Modal>
    </>
  );
}

function ImageCapabilities({ ui }: { ui: Ui }) {
  if (imageActions.canCopy && imageActions.canSave) return null;
  return <Label ui={ui}>当前宿主未提供全部图片剪贴板/下载能力。PNG 已保存在宿主路径。</Label>;
}
function TraceFilePath({ ui, path }: { ui: Ui; path?: string }) {
  if (!path) return null;
  return <Label ui={ui}>已保存到宿主：{path}</Label>;
}
function Notice({ ui, text }: { ui: Ui; text: string }) {
  if (!text) return null;
  return <Label ui={ui}>{text}</Label>;
}
function ProtocolButton({
  value,
  ui,
  format,
  setFormat,
}: {
  value: "openai-chat" | "openai-responses" | "anthropic-messages";
  ui: Ui;
  format: "openai-chat" | "openai-responses" | "anthropic-messages";
  setFormat: Dispatch<SetStateAction<"openai-chat" | "openai-responses" | "anthropic-messages">>;
}) {
  const onPressMemo1 = useCallback(() => setFormat(value), [setFormat, value]);
  return (
    <Button key={value} ui={ui} title={value} selected={format === value} onPress={onPressMemo1} />
  );
}

function AuthButton({
  ui,
  value,
  auth,
  setAuth,
}: {
  ui: Ui;
  value: "api-key" | "bearer";
  auth: "api-key" | "bearer";
  setAuth: Dispatch<SetStateAction<"api-key" | "bearer">>;
}) {
  const onPressMemo1 = useCallback(() => setAuth(value), [setAuth, value]);
  return (
    <Button ui={ui} key={value} title={value} selected={auth === value} onPress={onPressMemo1} />
  );
}

function DiagnosticLabel({ ui, index, line }: { ui: Ui; index: number; line: string }) {
  return (
    <Label ui={ui} key={index}>
      {line}
    </Label>
  );
}

function ModelCandidateButton({
  candidate,
  ui,
  work,
  update,
  save,
}: {
  candidate: rpc.ModelState["candidates"][number];
  ui: Ui;
  work: ReturnType<typeof useWork>;
  update: (state: rpc.ModelState) => void;
  save: (input: ReturnType<typeof rpc.modelSaveRpc.input.parse>) => Promise<rpc.ModelState>;
}) {
  const styleMemo1 = useMemo(() => {
    return { gap: 6 } as const;
  }, []);
  const onPressMemo2 = useCallback(
    () =>
      work.run(async () => {
        update(await save({ action: "adopt", id: candidate.id }));
      }),
    [work, update, save, candidate],
  );
  return (
    <View key={candidate.id} style={styleMemo1}>
      <Label ui={ui}>
        {candidate.label} · {candidate.format} · {candidate.model} · {candidate.baseUrl}
      </Label>
      <Button
        ui={ui}
        title={`采用 ${candidate.label}`}
        disabled={work.busy}
        onPress={onPressMemo2}
      />
    </View>
  );
}

function AssistModeButton({
  ui,
  value,
  name,
  job,
  mode,
  setMode,
}: {
  ui: Ui;
  value:
    | "prompt_write"
    | "prompt_optimize"
    | "message_polish"
    | "title_generate"
    | "description_polish"
    | "regex_generate";
  name: "提示词起草" | "提示词优化" | "消息润色" | "标题生成" | "说明润色" | "正则生成";
  job: {
    mode:
      | "prompt_write"
      | "prompt_optimize"
      | "message_polish"
      | "title_generate"
      | "description_polish"
      | "regex_generate";
    text: string;
    action?: "write" | "optimize" | "concise" | "structure" | "generate" | undefined;
    instruction?: string | undefined;
    context?: Record<string, unknown> | undefined;
    timeoutMs?: number | undefined;
  } | null;
  mode:
    | "prompt_write"
    | "prompt_optimize"
    | "message_polish"
    | "title_generate"
    | "description_polish"
    | "regex_generate";
  setMode: Dispatch<
    SetStateAction<
      | "prompt_write"
      | "prompt_optimize"
      | "message_polish"
      | "title_generate"
      | "description_polish"
      | "regex_generate"
    >
  >;
}) {
  const onPressMemo1 = useCallback(() => setMode(value), [setMode, value]);
  return (
    <Button
      ui={ui}
      key={value}
      title={name}
      disabled={!!job}
      selected={mode === value}
      onPress={onPressMemo1}
    />
  );
}

function AssistActionButton({
  action,
  ui,
  name,
  job,
  query,
  start,
}: {
  action: "write" | "optimize" | "concise" | "structure" | "generate";
  ui: Ui;
  name: "起草" | "优化" | "精简" | "结构化" | "生成";
  job: {
    mode:
      | "prompt_write"
      | "prompt_optimize"
      | "message_polish"
      | "title_generate"
      | "description_polish"
      | "regex_generate";
    text: string;
    action?: "write" | "optimize" | "concise" | "structure" | "generate" | undefined;
    instruction?: string | undefined;
    context?: Record<string, unknown> | undefined;
    timeoutMs?: number | undefined;
  } | null;
  query: { data?: rpc.ModelState };
  start: (action: rpc.AssistInput["action"]) => void;
}) {
  const onPressMemo1 = useCallback(() => start(action), [start, action]);
  return (
    <Button
      key={action}
      ui={ui}
      title={name}
      disabled={!!job || !query.data?.configured}
      onPress={onPressMemo1}
    />
  );
}

function ThemePreferenceButton({
  ui,
  mode,
  preference,
  work,
  cache,
  hostId,
  preferences,
}: {
  ui: Ui;
  mode: "system" | "light" | "dark";
  preference: rpc.ThemesState["preferences"] | undefined;
  work: ReturnType<typeof useWork>;
  cache: ReturnType<typeof useQueryClient>;
  hostId: string;
  preferences: (input: rpc.ThemesState["preferences"]) => Promise<rpc.ThemesState>;
}) {
  const onPressMemo1 = useCallback(() => {
    if (preference == null) return;
    return work.run(async () => {
      cache.setQueryData(["creative-themes", hostId], await preferences({ ...preference, mode }));
    });
  }, [work, cache, hostId, preferences, preference, mode]);
  return (
    <Button
      ui={ui}
      key={mode}
      title={preferenceLabels[mode]}
      selected={preference?.mode === mode}
      disabled={work.busy || !preference}
      onPress={onPressMemo1}
    />
  );
}

function SavedThemeRow({
  theme,
  ui,
  select,
  work,
  cache,
  hostId,
  preferences,
  preference,
  setDeleteId,
  deleteId,
  remove,
  editing,
  setEditing,
  setPalette,
  setTokens,
  setPreview,
}: {
  theme: rpc.CreativeTheme;
  ui: Ui;
  select: (theme: rpc.CreativeTheme) => void;
  work: ReturnType<typeof useWork>;
  cache: ReturnType<typeof useQueryClient>;
  hostId: string;
  preferences: (input: rpc.ThemesState["preferences"]) => Promise<rpc.ThemesState>;
  preference: rpc.ThemesState["preferences"] | undefined;
  setDeleteId: Dispatch<SetStateAction<string | null>>;
  deleteId: string | null;
  remove: (input: { id: string }) => Promise<rpc.ThemesState>;
  editing: rpc.ThemeInput;
  setEditing: Dispatch<SetStateAction<rpc.ThemeInput>>;
  setPalette: Dispatch<SetStateAction<string>>;
  setTokens: Dispatch<SetStateAction<string>>;
  setPreview: Dispatch<SetStateAction<rpc.CreativeTheme | null>>;
}) {
  const styleMemo1 = useMemo(() => {
    return {
      padding: 12,
      gap: 8,
      backgroundColor: theme.colors.background,
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: 8,
    } as const;
  }, [theme]);
  const styleMemo2 = useMemo(() => {
    return { color: theme.colors.foreground } as const;
  }, [theme]);
  const styleMemo3 = useMemo(() => {
    return { color: theme.colors.mutedForeground } as const;
  }, [theme]);
  const onPressMemo4 = useCallback(() => select(theme), [select, theme]);
  const onPressMemo5 = useCallback(() => {
    if (preference == null) return;
    return work.run(async () => {
      cache.setQueryData(
        ["creative-themes", hostId],
        await preferences({
          ...preference,
          [theme.appearance === "dark" ? "darkId" : "lightId"]: theme.id,
        }),
      );
    });
  }, [work, cache, hostId, preferences, preference, theme]);
  const onPressMemo6 = useCallback(() => setDeleteId(theme.id), [setDeleteId, theme]);
  const onPressMemo7 = useCallback(
    () =>
      work.run(async () => {
        cache.setQueryData(["creative-themes", hostId], await remove({ id: theme.id }));
        setDeleteId(null);
        if (editing.id === theme.id) {
          setEditing({ name: "新主题", appearance: "dark" });
          setPalette("{}");
          setTokens("{}");
          setPreview(null);
        }
      }),
    [
      work,
      cache,
      hostId,
      remove,
      theme,
      setDeleteId,
      editing,
      setEditing,
      setPalette,
      setTokens,
      setPreview,
    ],
  );
  const onPressMemo8 = useCallback(() => setDeleteId(null), [setDeleteId]);
  return (
    <View key={theme.id} style={styleMemo1}>
      <Text style={styleMemo2}>
        {theme.name} · {theme.appearance} · {theme.source}
      </Text>
      <Text style={styleMemo3}>
        {theme.description} · 对比度修正 {theme.adjustments.length} 项
      </Text>
      <Row>
        <Button ui={ui} title={`编辑 ${theme.name}`} onPress={onPressMemo4} />
        <Button
          ui={ui}
          title={`设为${theme.appearance === "dark" ? "深色" : "浅色"}宿主偏好`}
          disabled={work.busy}
          onPress={onPressMemo5}
        />
        <Button ui={ui} title={`删除 ${theme.name}`} onPress={onPressMemo6} />
      </Row>
      {deleteId === theme.id && (
        <Row>
          <Button ui={ui} title="确认删除主题" disabled={work.busy} onPress={onPressMemo7} />
          <Button ui={ui} title="取消删除" onPress={onPressMemo8} />
        </Row>
      )}
    </View>
  );
}

function ThemeAppearanceButton({
  ui,
  appearance,
  editing,
  setEditing,
}: {
  ui: Ui;
  appearance: "light" | "dark";
  editing: rpc.ThemeInput;
  setEditing: Dispatch<SetStateAction<rpc.ThemeInput>>;
}) {
  const onPressMemo1 = useCallback(
    () => setEditing((current) => ({ ...current, appearance })),
    [setEditing, appearance],
  );
  return (
    <Button
      ui={ui}
      key={appearance}
      title={appearance === "dark" ? "深色" : "浅色"}
      selected={editing.appearance === appearance}
      onPress={onPressMemo1}
    />
  );
}

function ThemeAdjustmentLabel({
  index,
  preview,
  fix,
}: {
  index: number;
  preview: rpc.CreativeTheme;
  fix: { key: string; before: string; after: string; ratio: number };
}) {
  const styleMemo1 = useMemo(() => {
    if (preview == null) return undefined;
    return { color: preview.colors.foreground } as const;
  }, [preview]);
  return (
    <Text key={index} style={styleMemo1}>
      {fix.key}: {fix.before} → {fix.after}，对比度 {fix.ratio.toFixed(2)}
    </Text>
  );
}

function TraceFormatButton({
  ui,
  value,
  format,
  setFormat,
}: {
  ui: Ui;
  value: "md" | "json";
  format: "md" | "json";
  setFormat: Dispatch<SetStateAction<"md" | "json">>;
}) {
  const onPressMemo1 = useCallback(() => setFormat(value), [setFormat, value]);
  return (
    <Button
      ui={ui}
      key={value}
      title={value === "md" ? "Markdown" : "JSON"}
      selected={format === value}
      onPress={onPressMemo1}
    />
  );
}

function RedactionRuleButton({
  ui,
  rule,
  rules,
  raw,
  setRules,
}: {
  ui: Ui;
  rule: "tokens" | "headers" | "urls" | "fields";
  rules: ("tokens" | "headers" | "urls" | "fields")[];
  raw: boolean;
  setRules: Dispatch<SetStateAction<("tokens" | "headers" | "urls" | "fields")[]>>;
}) {
  const onPressMemo1 = useCallback(
    () =>
      setRules((current) =>
        current.includes(rule) ? current.filter((item) => item !== rule) : [...current, rule],
      ),
    [setRules, rule],
  );
  return (
    <Button
      ui={ui}
      key={rule}
      title={`脱敏 ${rule}`}
      selected={rules.includes(rule)}
      disabled={raw}
      onPress={onPressMemo1}
    />
  );
}

function TraceGapLabel({ ui, index, gap }: { ui: Ui; index: number; gap: string }) {
  return (
    <Label ui={ui} key={index}>
      {gap}
    </Label>
  );
}

function ImageScopeButton({
  value,
  ui,
  name,
  scope,
  setScope,
  setPng,
}: {
  value: "with_prompt" | "reply_only" | "multiple";
  ui: Ui;
  name: "包含问题" | "仅回复" | "多段选择";
  scope: "with_prompt" | "reply_only" | "multiple";
  setScope: Dispatch<SetStateAction<"with_prompt" | "reply_only" | "multiple">>;
  setPng: Dispatch<SetStateAction<PngResult | null>>;
}) {
  const onPressMemo1 = useCallback(() => {
    setScope(value);
    setPng(null);
  }, [setScope, value, setPng]);
  return (
    <Button key={value} ui={ui} title={name} selected={scope === value} onPress={onPressMemo1} />
  );
}

function ImageDetailButton({
  value,
  ui,
  name,
  detail,
  setDetail,
  setPng,
}: {
  value: "messages_only" | "compact" | "expanded";
  ui: Ui;
  name: "仅消息" | "紧凑活动" | "完整活动";
  detail: "messages_only" | "compact" | "expanded";
  setDetail: Dispatch<SetStateAction<"messages_only" | "compact" | "expanded">>;
  setPng: Dispatch<SetStateAction<PngResult | null>>;
}) {
  const onPressMemo1 = useCallback(() => {
    setDetail(value);
    setPng(null);
  }, [setDetail, value, setPng]);
  return (
    <Button key={value} ui={ui} title={name} selected={detail === value} onPress={onPressMemo1} />
  );
}

function ImageEntryRow({
  entry,
  selectedIds,
  ui,
  maskedIds,
  maskedBlockKeys,
  setMaskedBlockKeys,
  toggle,
  setSelectedIds,
  setPng,
  setMaskedIds,
}: {
  entry: {
    id: string;
    kind: string;
    text: string;
    turnId?: string | undefined;
    timestamp?: string | undefined;
    blocks?: { key: string; type: string; markdown: string; masked: boolean }[] | undefined;
  };
  selectedIds: string[];
  ui: Ui;
  maskedIds: string[];
  maskedBlockKeys: string[];
  setMaskedBlockKeys: Dispatch<SetStateAction<string[]>>;
  toggle: (values: string[], value: string) => string[];
  setSelectedIds: Dispatch<SetStateAction<string[]>>;
  setPng: Dispatch<SetStateAction<PngResult | null>>;
  setMaskedIds: Dispatch<SetStateAction<string[]>>;
}) {
  const styleMemo1 = useMemo(() => {
    return {
      padding: 10,
      borderWidth: 1,
      borderColor: selectedIds.includes(entry.id) ? ui.theme.colors.accent : ui.theme.colors.border,
      gap: 6,
    } as const;
  }, [selectedIds, entry, ui]);
  const onPressMemo3 = useCallback(() => {
    setSelectedIds((current) => toggle(current, entry.id));
    setPng(null);
  }, [setSelectedIds, toggle, entry, setPng]);
  const onPressMemo4 = useCallback(() => {
    setMaskedIds((current) => toggle(current, entry.id));
    setPng(null);
  }, [setMaskedIds, toggle, entry, setPng]);
  return (
    <View key={entry.id} style={styleMemo1}>
      <Label ui={ui}>
        {entry.id} · {entry.kind} · {entry.turnId}
      </Label>
      <nativeUi.Markdown>
        {maskedIds.includes(entry.id)
          ? "[已遮盖]"
          : (entry.blocks
              ?.map((block) => (maskedBlockKeys.includes(block.key) ? "[已遮盖]" : block.markdown))
              .join("\n\n") ?? entry.text)}
      </nativeUi.Markdown>
      {!maskedIds.includes(entry.id) &&
        entry.blocks?.map((block) => (
          <MarkdownMaskButton
            key={block.key}
            block={block}
            ui={ui}
            maskedBlockKeys={maskedBlockKeys}
            setMaskedBlockKeys={setMaskedBlockKeys}
            toggle={toggle}
          />
        ))}
      <Row>
        <Button
          ui={ui}
          title={selectedIds.includes(entry.id) ? `取消选择 ${entry.id}` : `选择 ${entry.id}`}
          onPress={onPressMemo3}
        />
        <Button
          ui={ui}
          title={maskedIds.includes(entry.id) ? `解除遮盖 ${entry.id}` : `遮盖整段 ${entry.id}`}
          onPress={onPressMemo4}
        />
      </Row>
    </View>
  );
}

function ImageAppearanceButton({
  ui,
  value,
  appearance,
  setAppearance,
}: {
  ui: Ui;
  value: "light" | "dark";
  appearance: "light" | "dark";
  setAppearance: Dispatch<SetStateAction<"light" | "dark">>;
}) {
  const onPressMemo1 = useCallback(() => setAppearance(value), [setAppearance, value]);
  return (
    <Button
      ui={ui}
      key={value}
      title={value === "light" ? "浅色图片" : "深色图片"}
      selected={appearance === value}
      onPress={onPressMemo1}
    />
  );
}

function MarkdownMaskButton({
  block,
  ui,
  maskedBlockKeys,
  setMaskedBlockKeys,
  toggle,
}: {
  block: rpc.ImageBlock;
  ui: Ui;
  maskedBlockKeys: string[];
  setMaskedBlockKeys: Dispatch<SetStateAction<string[]>>;
  toggle: (values: string[], value: string) => string[];
}) {
  const masked = maskedBlockKeys.includes(block.key);
  const onPress = useCallback(
    () => setMaskedBlockKeys((current) => toggle(current, block.key)),
    [setMaskedBlockKeys, toggle, block.key],
  );
  return (
    <Button
      ui={ui}
      title={masked ? `解除遮盖 ${block.key}` : `遮盖 ${block.type} ${block.key}`}
      selected={masked}
      onPress={onPress}
    />
  );
}
