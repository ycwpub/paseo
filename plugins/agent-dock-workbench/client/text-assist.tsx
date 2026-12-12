import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, TextInput, View, type TextInputProps } from "react-native";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import {
  assistSchema,
  assistStream,
  modelStateRpc,
  type AssistInput,
  type AssistResult,
} from "../shared/creative.js";

export interface TextAssistColors {
  foreground: string;
  foregroundMuted: string;
  border: string;
  surface0: string;
  statusDanger: string;
}
export interface TextAssistOptions {
  mode: AssistInput["mode"];
  context?: AssistInput["context"] | (() => AssistInput["context"]);
  resetKey?: string | number;
  maxLength?: number;
}
export interface TextAssistControlProps extends TextAssistOptions {
  label: string;
  getValue: () => string;
  onChangeText: (text: string) => void;
  disabled?: boolean;
  colors: TextAssistColors;
}

const modes: [AssistInput["mode"], string][] = [
  ["prompt_write", "起草提示词"],
  ["prompt_optimize", "优化提示词"],
  ["message_polish", "润色消息"],
  ["title_generate", "生成标题"],
  ["description_polish", "优化说明"],
  ["regex_generate", "生成正则"],
];
const busyLabels: Record<AssistInput["mode"], string> = {
  prompt_write: "正在起草提示词…",
  prompt_optimize: "正在优化提示词…",
  message_polish: "正在润色消息…",
  title_generate: "正在生成标题…",
  description_polish: "正在优化说明…",
  regex_generate: "正在生成并校验正则…",
};

function AssistRequest({
  input,
  onDelta,
  onDone,
  onError,
}: {
  input: AssistInput;
  onDelta: (text: string) => void;
  onDone: (result: AssistResult) => void;
  onError: (error: string) => void;
}) {
  const active = useRef(true);
  const finished = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const state = useSubscription(assistStream, input, (event) => {
    if (!active.current || finished.current) return;
    if (event.type === "delta") onDelta(event.text);
    else {
      finished.current = true;
      if (event.type === "done") onDone(event.result);
      else onError(event.code);
    }
  });
  useEffect(() => {
    if (!active.current || finished.current) return;
    if (state.status === "error" || state.status === "closed") {
      finished.current = true;
      onError(state.status === "error" ? "LLM_CONNECTION_FAILED" : "LLM_STREAM_ABANDONED");
    }
  }, [state, onError]);
  useEffect(() => {
    const timer = setTimeout(
      () => {
        if (!active.current || finished.current) return;
        finished.current = true;
        onError("LLM_TIMEOUT");
      },
      (input.timeoutMs ?? 90000) + 1000,
    );
    return () => clearTimeout(timer);
  }, [input, onError]);
  return null;
}

/** Each mounted field owns its request and undo stack; changing records remounts both. */
export function TextAssistControl(props: TextAssistControlProps) {
  return <FieldControl key={props.resetKey} {...props} />;
}

function defaultAction(mode: AssistInput["mode"], text: string): AssistInput["action"] {
  if (mode.endsWith("generate")) return "generate";
  return text.trim() ? "optimize" : "write";
}

function useFieldAssist({
  label,
  getValue,
  onChangeText,
  disabled = false,
  mode: initialMode,
  context,
  maxLength,
}: TextAssistControlProps) {
  const readModel = useRpc(modelStateRpc);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [mode, setMode] = useState(initialMode);
  const [instruction, setInstruction] = useState("");
  const [job, setJob] = useState<{ id: number; input: AssistInput; original: string } | null>(null);
  const [preview, setPreview] = useState<{ result: AssistResult; original: string } | null>(null);
  const [stream, setStream] = useState("");
  const [error, setError] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const generation = useRef(0);
  const mounted = useRef(true);
  const current = useRef({ getValue, onChangeText, disabled });
  current.current = { getValue, onChangeText, disabled };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const cancel = useCallback(() => {
    generation.current++;
    setJob(null);
    setPreview(null);
    setStream("");
    setLoading(false);
    setOpen(false);
  }, []);
  useEffect(() => {
    if (disabled) cancel();
  }, [disabled, cancel]);
  const show = useCallback(async () => {
    if (disabled || loading || job) return;
    const id = ++generation.current;
    setOpen(true);
    setPreview(null);
    setError("");
    setLoading(true);
    try {
      const state = await readModel({});
      if (!mounted.current || id !== generation.current) return;
      setConfigured(state.configured);
      if (!state.configured) setError("请先在工作台的创作设置中配置模型端点。");
    } catch {
      if (mounted.current && id === generation.current) setError("无法读取模型配置，请检查连接。");
    } finally {
      if (mounted.current && id === generation.current) setLoading(false);
    }
  }, [disabled, loading, job, readModel]);
  const generate = useCallback(
    (action?: AssistInput["action"]) => {
      if (disabled || job || loading || !configured) return;
      const original = current.current.getValue();
      const resolvedMode = mode === "prompt_optimize" && !original.trim() ? "prompt_write" : mode;
      if (resolvedMode === "message_polish" && !original.trim() && !instruction.trim()) {
        setError("请输入消息或说明写作要求。");
        return;
      }
      try {
        const resolvedContext = typeof context === "function" ? context() : context;
        const input = assistSchema.parse({
          mode: resolvedMode,
          action: action ?? defaultAction(resolvedMode, original),
          text: original,
          instruction,
          context: {
            ...resolvedContext,
            field: label,
            ...(maxLength ? { maxChars: maxLength } : {}),
          },
          timeoutMs: 90000,
        });
        setError("");
        setPreview(null);
        setStream("");
        setJob({ id: ++generation.current, input, original });
      } catch {
        setError("文本或上下文超出限制，请缩短后重试。");
      }
    },
    [disabled, job, loading, configured, mode, instruction, context, label, maxLength],
  );
  const complete = useCallback(
    (result: AssistResult) => {
      if (!job || job.id !== generation.current || current.current.disabled) return;
      setJob(null);
      if (current.current.getValue() !== job.original) {
        setError("原文已修改，请基于当前内容重新生成。");
        return;
      }
      setPreview({ result, original: job.original });
    },
    [job],
  );
  const fail = useCallback((code: string) => {
    setJob(null);
    setPreview(null);
    setError(code);
  }, []);
  const apply = useCallback(() => {
    if (!preview || current.current.disabled) return;
    if (current.current.getValue() !== preview.original) {
      setPreview(null);
      setError("原文已修改，请基于当前内容重新生成。");
      return;
    }
    const text = preview.result.pattern ?? preview.result.text;
    if (maxLength && text.length > maxLength) {
      setError(`生成结果超过字段长度限制（${maxLength}），请重新生成。`);
      return;
    }
    if (text !== preview.original) {
      current.current.onChangeText(text);
      setHistory((stack) => [...stack, preview.original].slice(-20));
    }
    setPreview(null);
    setOpen(false);
  }, [preview, maxLength]);
  const undo = useCallback(() => {
    if (disabled || job || loading || !history.length) return;
    current.current.onChangeText(history[history.length - 1]!);
    setHistory((stack) => stack.slice(0, -1));
    setPreview(null);
    setOpen(false);
  }, [disabled, job, loading, history]);
  const delta = useCallback((text: string) => setStream((value) => value + text), []);
  const selectMode = useCallback((value: AssistInput["mode"]) => {
    setMode(value);
    setPreview(null);
  }, []);
  return {
    open,
    loading,
    configured,
    mode,
    instruction,
    setInstruction,
    job,
    preview,
    stream,
    error,
    history,
    cancel,
    show,
    generate,
    complete,
    fail,
    apply,
    undo,
    delta,
    selectMode,
  };
}

const layout = { gap: 6 };
const row = { flexDirection: "row", flexWrap: "wrap", gap: 6 } as const;
type FieldState = ReturnType<typeof useFieldAssist>;
function AssistButton({
  name,
  label,
  children,
  onPress,
  disabled = false,
  colors,
}: {
  name: string;
  label: string;
  children: string;
  onPress: () => void;
  disabled?: boolean;
  colors: TextAssistColors;
}) {
  const style = useMemo(
    () => ({
      padding: 6,
      borderRadius: 4,
      borderWidth: 1,
      borderColor: colors.border,
      opacity: disabled ? 0.5 : 1,
    }),
    [colors.border, disabled],
  );
  const textStyle = useMemo(() => ({ color: colors.foreground }), [colors.foreground]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${name}: ${label}`}
      disabled={disabled}
      onPress={onPress}
      style={style}
    >
      <Text style={textStyle}>{children}</Text>
    </Pressable>
  );
}
function ModeButton({
  value,
  title,
  state,
  ...props
}: {
  value: AssistInput["mode"];
  title: string;
  state: FieldState;
  label: string;
  colors: TextAssistColors;
  disabled: boolean;
}) {
  const { selectMode } = state;
  const select = useCallback(() => selectMode(value), [selectMode, value]);
  return (
    <AssistButton
      {...props}
      name={`Mode ${value}`}
      onPress={select}
    >{`${value === state.mode ? "✓ " : ""}${title}`}</AssistButton>
  );
}
function AssistPreview({
  state,
  label,
  colors,
}: {
  state: FieldState;
  label: string;
  colors: TextAssistColors;
}) {
  const textStyle = useMemo(() => ({ color: colors.foreground }), [colors.foreground]);
  const dangerStyle = useMemo(() => ({ color: colors.statusDanger }), [colors.statusDanger]);
  if (!state.preview) return null;
  const { result } = state.preview;
  return (
    <View style={layout}>
      <Text selectable accessibilityLabel={`AI preview: ${label}`} style={textStyle}>
        {result.pattern ?? result.text}
      </Text>
      {result.flags && <Text style={textStyle}>flags: {result.flags}</Text>}
      {result.explanation && <Text style={textStyle}>{result.explanation}</Text>}
      {result.truncated && <Text style={dangerStyle}>结果被截断，请检查后再应用。</Text>}
      <AssistButton name="Apply" label={label} colors={colors} onPress={state.apply}>
        应用到当前字段
      </AssistButton>
    </View>
  );
}
function AssistPanel({
  state,
  label,
  colors,
  initialMode,
  disabled,
}: {
  state: FieldState;
  label: string;
  colors: TextAssistColors;
  initialMode: AssistInput["mode"];
  disabled: boolean;
}) {
  const panelStyle = useMemo(
    () => ({
      gap: 6,
      padding: 8,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface0,
    }),
    [colors.border, colors.surface0],
  );
  const textStyle = useMemo(() => ({ color: colors.foreground }), [colors.foreground]);
  const mutedStyle = useMemo(() => ({ color: colors.foregroundMuted }), [colors.foregroundMuted]);
  const dangerStyle = useMemo(() => ({ color: colors.statusDanger }), [colors.statusDanger]);
  const { generate } = state;
  const normal = useCallback(() => generate(), [generate]);
  const concise = useCallback(() => generate("concise"), [generate]);
  const structure = useCallback(() => generate("structure"), [generate]);
  const locked = disabled || state.loading || !!state.job;
  const generationLocked = locked || !state.configured;
  return (
    <View style={panelStyle}>
      <Text style={mutedStyle}>{label} · 仅修改当前字段，不自动保存或发送</Text>
      <View style={row}>
        {modes
          .filter(
            ([value]) =>
              value === initialMode ||
              (initialMode.startsWith("prompt") && value.startsWith("prompt")),
          )
          .map(([value, title]) => (
            <ModeButton
              key={value}
              value={value}
              title={title}
              state={state}
              label={label}
              colors={colors}
              disabled={locked}
            />
          ))}
      </View>
      <TextInput
        accessibilityLabel={`AI instructions: ${label}`}
        placeholder="补充写作要求（可选）"
        placeholderTextColor={colors.foregroundMuted}
        value={state.instruction}
        onChangeText={state.setInstruction}
        editable={!locked}
        multiline
        style={textStyle}
      />
      {state.loading && <Text style={textStyle}>正在读取模型配置…</Text>}
      {state.job && (
        <>
          <Text accessibilityRole="alert" style={textStyle}>
            {busyLabels[state.job.input.mode]}
          </Text>
          <Text selectable style={textStyle}>
            {state.stream}
          </Text>
          <AssistRequest
            key={state.job.id}
            input={state.job.input}
            onDelta={state.delta}
            onDone={state.complete}
            onError={state.fail}
          />
        </>
      )}
      {state.error !== "" && (
        <Text accessibilityRole="alert" style={dangerStyle}>
          {state.error}
        </Text>
      )}
      <AssistPreview state={state} label={label} colors={colors} />
      <View style={row}>
        <AssistButton
          name="Generate"
          label={label}
          colors={colors}
          onPress={normal}
          disabled={generationLocked}
        >
          生成
        </AssistButton>
        {!initialMode.endsWith("generate") && (
          <AssistButton
            name="Concise"
            label={label}
            colors={colors}
            onPress={concise}
            disabled={generationLocked}
          >
            更简洁
          </AssistButton>
        )}
        {initialMode.startsWith("prompt") && (
          <AssistButton
            name="Structure"
            label={label}
            colors={colors}
            onPress={structure}
            disabled={generationLocked}
          >
            结构化
          </AssistButton>
        )}
        <AssistButton name="Cancel" label={label} colors={colors} onPress={state.cancel}>
          取消
        </AssistButton>
      </View>
    </View>
  );
}
function FieldControl(props: TextAssistControlProps) {
  const state = useFieldAssist(props);
  const { show } = state;
  const open = useCallback(() => {
    void show();
  }, [show]);
  const { colors, label, disabled = false, mode } = props;
  const locked = disabled || state.loading || !!state.job;
  return (
    <View style={layout}>
      <View style={row}>
        <AssistButton
          name="AI assist"
          label={label}
          colors={colors}
          onPress={open}
          disabled={locked}
        >
          AI 辅助
        </AssistButton>
        {state.history.length > 0 && (
          <AssistButton
            name="Undo AI edit"
            label={label}
            colors={colors}
            onPress={state.undo}
            disabled={locked}
          >{`撤销 AI 写入（${state.history.length}）`}</AssistButton>
        )}
      </View>
      {state.open && (
        <AssistPanel
          state={state}
          label={label}
          colors={colors}
          initialMode={mode}
          disabled={disabled}
        />
      )}
    </View>
  );
}

export function TextAssistField({
  label,
  value,
  onChangeText,
  mode,
  context,
  resetKey,
  colors,
  ...props
}: Omit<TextInputProps, "onChangeText"> &
  TextAssistOptions & {
    label: string;
    value: string;
    onChangeText: (value: string) => void;
    colors: TextAssistColors;
  }) {
  const current = useRef(value);
  current.current = value;
  const read = useCallback(() => current.current, []);
  return (
    <View style={layout}>
      <TextInput {...props} accessibilityLabel={label} value={value} onChangeText={onChangeText} />
      <TextAssistControl
        label={label}
        mode={mode}
        context={context}
        resetKey={resetKey}
        maxLength={props.maxLength}
        getValue={read}
        onChangeText={onChangeText}
        disabled={props.editable === false || props.secureTextEntry}
        colors={colors}
      />
    </View>
  );
}
