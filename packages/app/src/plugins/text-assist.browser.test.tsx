import { createRef, useCallback, useMemo, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { I18nextProvider } from "react-i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { PluginRpcProvider, type PluginSubscriptionObserver } from "@getpaseo/plugin/client/host";
import type { PluginScreenProps, PluginSubscriptionHandle } from "@getpaseo/plugin/client";
import { FormTextInput } from "@/components/ui/form-field";
import { EditingTextInput, type EditingTextInputHandle } from "@/components/ui/text-input";
import { i18n } from "@/i18n/i18next";
import { APP_SETTINGS_KEY } from "@/hooks/use-settings/storage";
import { ChatSection } from "@/screens/settings/chat/chat-section";
import { lightTheme } from "@/styles/theme";
import { useSessionStore } from "@/stores/session-store";
import { ComposerTextAssist, HostTextAssistScope, type HostTextAssistOptions } from "./text-assist";
import { LarkGroupMessageProcessorProcessingFields } from "@/screens/settings/channels/lark-group-message-processor-processing-fields";
import { LarkPromptSettingsFields } from "@/screens/settings/channels/lark-prompt-settings-fields";
import type { LarkPromptSettings } from "@/screens/settings/channels/lark-prompt-settings-form-model";
import { BoardsPanel } from "../../../../plugins/agent-dock-workbench/client/boards";
import { CompanionPanel } from "../../../../plugins/agent-dock-workbench/client/companion";
import { hydratedBoard } from "../../../../plugins/agent-dock-workbench/shared/boards";
import {
  companionStateSchema,
  defaultLifecycleConfig,
} from "../../../../plugins/agent-dock-workbench/shared/companion";
import type { AssistInput } from "../../../../plugins/agent-dock-workbench/shared/creative";

const registry = vi.hoisted(() => ({ installations: new Map<string, unknown>(), snapshot: [] }));
vi.mock("./registry", () => ({
  pluginRegistry: { getSnapshot: () => registry.snapshot, subscribe: () => () => {} },
  useInstalledPlugins: () => registry.snapshot,
  usePluginInstallations: () => registry.snapshot,
  usePluginCatalogStatus: () => "ready",
  usePluginEvaluationError: () => undefined,
  useInstalledPlugin: (host: string, id: string) =>
    id === "agent-dock-workbench" ? (registry.installations.get(host) ?? null) : null,
}));
// The host injects these declared SDK UI exports when loading a plugin bundle.
vi.mock("@getpaseo/plugin/client/ui", async () => {
  const native = await import("react-native");
  return { ScrollView: native.ScrollView, AgentChat: () => null };
});

interface Job {
  method: string;
  input: AssistInput;
  observer: PluginSubscriptionObserver;
  release: ReturnType<typeof vi.fn>;
}
const jobs: Job[] = [];
const methods = new Map<string, unknown>();
const invoke = vi.fn(async (method: string) => {
  if (methods.has(method)) return methods.get(method);
  throw new Error(`Unexpected RPC ${method}`);
});
const subscribe = vi.fn(
  (
    method: string,
    input: unknown,
    observer: PluginSubscriptionObserver,
  ): PluginSubscriptionHandle => {
    const release = vi.fn();
    const handle = Object.assign(release, {
      ready: Promise.resolve(),
      release: async () => {
        release();
      },
    });
    jobs.push({ method, input: input as AssistInput, observer, release });
    return handle;
  },
);
let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;

function mount(children: ReactNode) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  render(children);
}
function render(children: ReactNode) {
  flushSync(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>{children}</I18nextProvider>
      </QueryClientProvider>,
    ),
  );
}
function installation() {
  return { invoke, subscribe, lifetime: new AbortController() };
}
beforeEach(async () => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await AsyncStorage.removeItem(APP_SETTINGS_KEY);
  await i18n.changeLanguage("en");
  jobs.length = 0;
  invoke.mockClear();
  subscribe.mockClear();
  methods.clear();
  methods.set("creative.model.state", { configured: true, apiKeySet: true });
  registry.installations.set("host-a", installation());
});
afterEach(async () => {
  vi.restoreAllMocks();
  flushSync(() => root?.unmount());
  container?.remove();
  registry.installations.clear();
  useSessionStore.getState().clearSession("host-a");
  queryClient.clear();
  await AsyncStorage.removeItem(APP_SETTINGS_KEY);
});
const button = (name: string, label: string) =>
  page.getByRole("button", { name: `${name}: ${label}`, exact: true });
async function generate(label: string) {
  await button("AI assist", label).click();
  await button("Generate", label).click();
  await vi.waitFor(() =>
    expect(
      jobs.some(
        (job) => job.method === "creative.assist.stream" && job.input.context?.field === label,
      ),
    ).toBe(true),
  );
  return jobs.findLast((job) => job.method === "creative.assist.stream")!;
}
async function done(job: Job, text: string, extra: Record<string, unknown> = {}) {
  flushSync(() =>
    job.observer.event({
      type: "done",
      result: { text, model: "fixture", truncated: false, ...extra },
    }),
  );
}

function NativeFields({
  host = "host-a",
  record = "one",
  disabled = false,
  maxLength,
}: {
  host?: string;
  record?: string;
  disabled?: boolean;
  maxLength?: number;
}) {
  const [prompt, setPrompt] = useState("Original {{message}}");
  const [title, setTitle] = useState("Untouched title");
  const options = useMemo<HostTextAssistOptions>(
    () => ({
      serverId: host,
      resetKey: record,
      mode: "prompt_optimize",
      label: "System prompt",
      context: { purpose: "Agent instructions", sessionTitle: title, variables: ["message"] },
    }),
    [host, record, title],
  );
  return (
    <>
      <FormTextInput
        value={prompt}
        onChangeText={setPrompt}
        textAssist={options}
        multiline
        accessibilityLabel="System prompt"
        editable={!disabled}
        maxLength={maxLength}
      />
      <FormTextInput value={title} onChangeText={setTitle} accessibilityLabel="Session title" />
      <output data-testid="native-state">{prompt}</output>
    </>
  );
}
test("native field applies via its editing handle and change callback, undo stays field-local", async () => {
  mount(<NativeFields />);
  const job = await generate("System prompt");
  expect(job.input).toMatchObject({
    text: "Original {{message}}",
    context: { field: "System prompt", sessionTitle: "Untouched title", variables: ["message"] },
  });
  await done(job, "First {{message}}");
  await expect
    .element(page.getByRole("textbox", { name: "System prompt", exact: true }))
    .toHaveValue("Original {{message}}");
  await button("Apply", "System prompt").click();
  await expect
    .element(page.getByRole("textbox", { name: "System prompt", exact: true }))
    .toHaveValue("First {{message}}");
  expect(container.querySelector("output")?.textContent).toBe("First {{message}}");
  await done(await generate("System prompt"), "Second {{message}}");
  await button("Apply", "System prompt").click();
  await button("Undo AI edit", "System prompt").click();
  await expect
    .element(page.getByRole("textbox", { name: "System prompt", exact: true }))
    .toHaveValue("First {{message}}");
  await button("Undo AI edit", "System prompt").click();
  await expect
    .element(page.getByRole("textbox", { name: "System prompt", exact: true }))
    .toHaveValue("Original {{message}}");
  await expect
    .element(page.getByRole("textbox", { name: "Session title", exact: true }))
    .toHaveValue("Untouched title");
});
test("native cancellation releases transport and ignores late completion", async () => {
  mount(<NativeFields />);
  const job = await generate("System prompt");
  await button("Cancel", "System prompt").click();
  expect(job.release).toHaveBeenCalledOnce();
  await done(job, "Late replacement");
  await expect
    .element(page.getByRole("textbox", { name: "System prompt", exact: true }))
    .toHaveValue("Original {{message}}");
  await expect.element(button("Apply", "System prompt")).not.toBeInTheDocument();
});
test("cancelled model reads cannot reopen a field or overwrite a newer model result", async () => {
  let resolveModel!: (value: unknown) => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveModel = resolve;
      }),
  );
  mount(<NativeFields />);
  await button("AI assist", "System prompt").click();
  await button("Cancel", "System prompt").click();
  const job = await generate("System prompt");
  resolveModel({ configured: false, apiKeySet: false });
  await done(job, "Current model result");
  await button("Apply", "System prompt").click();
  await expect
    .element(page.getByRole("textbox", { name: "System prompt", exact: true }))
    .toHaveValue("Current model result");
});
test("a field never falls back to another host and installation reload releases its request", async () => {
  mount(<NativeFields host="host-b" />);
  await expect.element(button("AI assist", "System prompt")).not.toBeInTheDocument();
  expect(invoke).not.toHaveBeenCalled();
  const invokeB = vi.fn(async (method: string) => methods.get(method));
  const subscribeB = vi.fn(subscribe);
  registry.installations.set("host-b", {
    invoke: invokeB,
    subscribe: subscribeB,
    lifetime: new AbortController(),
  });
  render(<NativeFields host="host-b" />);
  const job = await generate("System prompt");
  expect(invokeB).toHaveBeenCalledOnce();
  expect(subscribeB).toHaveBeenCalledOnce();
  expect(invoke).not.toHaveBeenCalled();
  registry.installations.set("host-b", {
    invoke: invokeB,
    subscribe: subscribeB,
    lifetime: new AbortController(),
  });
  render(<NativeFields host="host-b" />);
  expect(job.release).toHaveBeenCalledOnce();
  await done(job, "Old installation result");
  await expect
    .element(page.getByRole("textbox", { name: "System prompt", exact: true }))
    .toHaveValue("Original {{message}}");
});
test("unmounting an editor releases its stream and late events cannot update a new editor", async () => {
  mount(<NativeFields />);
  const job = await generate("System prompt");
  render(null);
  expect(job.release).toHaveBeenCalledOnce();
  render(<NativeFields />);
  await done(job, "Unmounted editor result");
  await expect
    .element(page.getByRole("textbox", { name: "System prompt", exact: true }))
    .toHaveValue("Original {{message}}");
  await expect.element(button("Apply", "System prompt")).not.toBeInTheDocument();
});
test("client timeout releases an abandoned stream and retains the field value", async () => {
  let expire: (() => void) | undefined;
  const originalTimeout = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation((handler, delay, ...args) => {
    if (delay === 91000 && typeof handler === "function") expire = () => handler(...args);
    return originalTimeout(handler, delay, ...args);
  });
  mount(<NativeFields />);
  const job = await generate("System prompt");
  expect(expire).toBeDefined();
  flushSync(() => expire!());
  await expect.element(page.getByRole("alert")).toHaveTextContent("LLM_TIMEOUT");
  expect(job.release).toHaveBeenCalledOnce();
  await done(job, "Timed out result");
  await expect
    .element(page.getByRole("textbox", { name: "System prompt", exact: true }))
    .toHaveValue("Original {{message}}");
});
test("malformed stream events fail through the public schema without modifying the field", async () => {
  mount(<NativeFields />);
  const job = await generate("System prompt");
  flushSync(() => job.observer.event({ type: "done", result: { text: 123 } }));
  await expect.element(page.getByRole("alert")).toHaveTextContent("LLM_CONNECTION_FAILED");
  expect(job.release).toHaveBeenCalled();
  await expect
    .element(page.getByRole("textbox", { name: "System prompt", exact: true }))
    .toHaveValue("Original {{message}}");
});
test("contextual presets and instructions use the current editor value", async () => {
  mount(<NativeFields />);
  await button("AI assist", "System prompt").click();
  await page
    .getByRole("textbox", { name: "AI instructions: System prompt", exact: true })
    .fill("Preserve {{message}}");
  await button("Concise", "System prompt").click();
  await vi.waitFor(() => expect(jobs).toHaveLength(1));
  expect(jobs[0]!.input).toMatchObject({
    action: "concise",
    instruction: "Preserve {{message}}",
    text: "Original {{message}}",
  });
  await done(jobs[0]!, "Concise {{message}}");
  await button("Apply", "System prompt").click();
  await button("AI assist", "System prompt").click();
  await button("Structure", "System prompt").click();
  await vi.waitFor(() => expect(jobs).toHaveLength(2));
  expect(jobs[1]!.input).toMatchObject({
    action: "structure",
    instruction: "Preserve {{message}}",
    text: "Concise {{message}}",
  });
  await button("Cancel", "System prompt").click();
});
test("native manual edits invalidate both in-flight results and ready previews", async () => {
  mount(<NativeFields />);
  const job = await generate("System prompt");
  await page
    .getByRole("textbox", { name: "System prompt", exact: true })
    .fill("Current manual text");
  await done(job, "Stale draft");
  await expect.element(button("Apply", "System prompt")).not.toBeInTheDocument();
  await button("Cancel", "System prompt").click();
  await done(await generate("System prompt"), "New preview");
  await page.getByRole("textbox", { name: "System prompt", exact: true }).fill("Even newer text");
  await button("Apply", "System prompt").click();
  await expect
    .element(page.getByRole("textbox", { name: "System prompt", exact: true }))
    .toHaveValue("Even newer text");
  await expect.element(button("Undo AI edit", "System prompt")).not.toBeInTheDocument();
});
test("host changes, record changes and disabling a field release its request and reset undo", async () => {
  registry.installations.set("host-b", installation());
  mount(<NativeFields />);
  const first = await generate("System prompt");
  render(<NativeFields host="host-b" />);
  expect(first.release).toHaveBeenCalledOnce();
  await done(first, "Old host");
  const second = await generate("System prompt");
  render(<NativeFields host="host-b" record="two" />);
  expect(second.release).toHaveBeenCalledOnce();
  await done(await generate("System prompt"), "Record two");
  await button("Apply", "System prompt").click();
  render(<NativeFields host="host-b" record="three" />);
  await expect.element(button("Undo AI edit", "System prompt")).not.toBeInTheDocument();
  const third = await generate("System prompt");
  render(<NativeFields host="host-b" record="three" disabled />);
  await vi.waitFor(() => expect(third.release).toHaveBeenCalledOnce());
  await done(third, "Disabled replacement");
  await expect.element(button("AI assist", "System prompt")).toBeDisabled();
  await expect
    .element(page.getByRole("textbox", { name: "System prompt", exact: true }))
    .toHaveValue("Record two");
});
test("missing installation and credential fields do not expose assistance", async () => {
  const change = vi.fn();
  registry.installations.clear();
  mount(<NativeFields />);
  await expect.element(button("AI assist", "System prompt")).not.toBeInTheDocument();
  registry.installations.set("host-a", installation());
  render(
    <FormTextInput
      value="secret"
      onChangeText={change}
      secureTextEntry
      textAssist={credentialOptions}
      accessibilityLabel="Credential"
    />,
  );
  expect(container.querySelector('[aria-label^="AI assist:"]')).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});
test("model and stream failures keep current text, and a retry can apply", async () => {
  methods.set("creative.model.state", { configured: false, apiKeySet: false });
  mount(<NativeFields />);
  await button("AI assist", "System prompt").click();
  await expect.element(button("Generate", "System prompt")).toBeDisabled();
  await button("Cancel", "System prompt").click();
  methods.set("creative.model.state", { configured: true, apiKeySet: true });
  const job = await generate("System prompt");
  flushSync(() => job.observer.closed(new Error("offline")));
  await expect.element(page.getByRole("alert")).toHaveTextContent("LLM_CONNECTION_FAILED");
  expect(job.release).toHaveBeenCalledOnce();
  await button("Cancel", "System prompt").click();
  await done(await generate("System prompt"), "Recovered");
  await button("Apply", "System prompt").click();
  await expect
    .element(page.getByRole("textbox", { name: "System prompt", exact: true }))
    .toHaveValue("Recovered");
});
test("no-op edits create no undo and field length limits reject oversized results", async () => {
  mount(<NativeFields maxLength={40} />);
  await done(await generate("System prompt"), "Original {{message}}");
  await button("Apply", "System prompt").click();
  await expect.element(button("Undo AI edit", "System prompt")).not.toBeInTheDocument();
  await done(await generate("System prompt"), "x".repeat(41));
  await button("Apply", "System prompt").click();
  await expect
    .element(page.getByRole("textbox", { name: "System prompt", exact: true }))
    .toHaveValue("Original {{message}}");
});
test("native undo history is capped at twenty edits", async () => {
  mount(<NativeFields />);
  for (let index = 1; index <= 21; index++) {
    await done(await generate("System prompt"), `Revision ${index}`);
    await button("Apply", "System prompt").click();
  }
  for (let index = 0; index < 20; index++) await button("Undo AI edit", "System prompt").click();
  await expect
    .element(page.getByRole("textbox", { name: "System prompt", exact: true }))
    .toHaveValue("Revision 1");
  await expect.element(button("Undo AI edit", "System prompt")).not.toBeInTheDocument();
}, 30000);

function LarkFields() {
  const [reply, setReply] = useState("Reply to {{message}}");
  const [settings, setSettings] = useState<LarkPromptSettings>({
    promptVariables: [{ type: "regex", name: "order", pattern: "old" }],
    includeCurrentMessage: true,
    includeInvocationContext: true,
  });
  const form = useMemo(
    () => ({ processingType: "ai" as const, replyPrompt: reply, bashScript: "exit 0" }),
    [reply],
  );
  return (
    <HostTextAssistScope serverId="host-a" mode="prompt_optimize" resetKey="processor">
      <LarkGroupMessageProcessorProcessingFields
        form={form}
        supportsBash
        onTypeChange={ignore}
        onReplyPromptChange={setReply}
        onBashScriptChange={ignore}
      />
      <LarkPromptSettingsFields serverId="host-a" settings={settings} onChange={setSettings} />
      <output data-testid="lark-state">{JSON.stringify({ reply, settings })}</output>
    </HostTextAssistScope>
  );
}
function ignore() {}
const credentialOptions: HostTextAssistOptions = { serverId: "host-a", mode: "prompt_optimize" };
test("actual Lark reply and variable regex fields use context, apply and undo without saving", async () => {
  const store = useSessionStore.getState();
  store.initializeSession("host-a", null);
  store.updateSessionServerInfo("host-a", {
    serverId: "host-a",
    hostname: null,
    version: null,
    features: { larkPromptSettings: true },
  });
  mount(<LarkFields />);
  const reply = await generate("回答提示词");
  expect(reply.input.context?.variables).toEqual(["message", "context", "lark_invocation_context"]);
  await done(reply, "Better {{message}}");
  await button("Apply", "回答提示词").click();
  await expect
    .element(page.getByRole("textbox", { name: "回答提示词", exact: true }))
    .toHaveValue("Better {{message}}");
  await button("Undo AI edit", "回答提示词").click();
  const regex = await generate("正则表达式 1");
  expect(regex.input).toMatchObject({
    mode: "regex_generate",
    text: "old",
    context: { variables: ["order"] },
  });
  await done(regex, "explanation", { pattern: "order=(\\w+)", flags: "i" });
  await button("Apply", "正则表达式 1").click();
  expect(container.querySelector('[data-testid="lark-state"]')?.textContent).toContain(
    "order=(\\\\w+)",
  );
  await button("Undo AI edit", "正则表达式 1").click();
  expect(container.querySelector('[data-testid="lark-state"]')?.textContent).toContain(
    '"pattern":"old"',
  );
  expect(invoke.mock.calls.every(([method]) => method === "creative.model.state")).toBe(true);
});

function ComposerFields() {
  const input = createRef<EditingTextInputHandle>();
  const source = useMemo(() => {
    let value = "Composer draft";
    const listeners = new Set<() => void>();
    return {
      getSnapshot: () => value,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      change: (next: string) => {
        value = next;
        for (const listener of listeners) listener();
      },
    };
  }, []);
  const replace = useCallback(
    (next: string) => {
      input.current?.replaceText(next);
      source.change(next);
    },
    [input, source],
  );
  return (
    <>
      <EditingTextInput
        ref={input}
        initialValue="Composer draft"
        onChangeText={source.change}
        accessibilityLabel="Message editor"
        multiline
      />
      <ComposerTextAssist
        serverId="host-a"
        label="Message"
        resetKey="agent-one"
        text={source}
        onChangeText={replace}
      />
    </>
  );
}
test("chat visibility switch hides both assist entries, preserves drafts, and survives reload", async () => {
  const fields = (
    <>
      <ChatSection />
      <ComposerFields />
      <NativeFields />
    </>
  );
  mount(fields);
  const toggle = page.getByRole("switch", { name: "Show AI assist", exact: true });
  await expect.element(toggle).toBeChecked();
  await expect.element(button("AI assist", "Message")).toBeInTheDocument();
  await expect.element(button("AI assist", "System prompt")).toBeInTheDocument();
  await page.getByRole("textbox", { name: "Message editor", exact: true }).fill("Keep this draft");
  const job = await generate("Message");
  await toggle.click();
  await expect.element(toggle).not.toBeChecked();
  await expect.element(button("AI assist", "Message")).not.toBeInTheDocument();
  await expect.element(button("AI assist", "System prompt")).not.toBeInTheDocument();
  expect(job.release).toHaveBeenCalledOnce();
  await done(job, "Late replacement");
  await expect
    .element(page.getByRole("textbox", { name: "Message editor", exact: true }))
    .toHaveValue("Keep this draft");
  await expect
    .element(page.getByRole("textbox", { name: "System prompt", exact: true }))
    .toHaveValue("Original {{message}}");
  await vi.waitFor(async () => {
    expect(JSON.parse((await AsyncStorage.getItem(APP_SETTINGS_KEY))!).showTextAssist).toBe(false);
  });

  render(null);
  queryClient.clear();
  invoke.mockClear();
  subscribe.mockClear();
  render(fields);
  await expect.element(toggle).not.toBeChecked();
  await expect.element(button("AI assist", "Message")).not.toBeInTheDocument();
  await expect.element(button("AI assist", "System prompt")).not.toBeInTheDocument();
  expect(invoke).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
  await toggle.click();
  await expect.element(button("AI assist", "Message")).toBeInTheDocument();
  await expect.element(button("AI assist", "System prompt")).toBeInTheDocument();
  await done(await generate("Message"), "Enabled again");
  await button("Apply", "Message").click();
  await expect
    .element(page.getByRole("textbox", { name: "Message editor", exact: true }))
    .toHaveValue("Enabled again");
});

test("visibility switch reports a storage failure and restores the previous choice", async () => {
  mount(
    <>
      <ChatSection />
      <ComposerFields />
    </>,
  );
  const toggle = page.getByRole("switch", { name: "Show AI assist", exact: true });
  await expect.element(toggle).toBeChecked();
  await expect.element(button("AI assist", "Message")).toBeInTheDocument();
  const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(AsyncStorage, "setItem").mockRejectedValueOnce(new Error("Storage unavailable"));
  await toggle.click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Could not save this setting. Please try again.");
  await expect.element(toggle).toBeChecked();
  await expect.element(button("AI assist", "Message")).toBeInTheDocument();
  expect(errorLog).toHaveBeenCalled();
  await toggle.click();
  await expect.element(toggle).not.toBeChecked();
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
});

test("composer live editor is applied and undone; cancelled responses never send or replace text", async () => {
  mount(<ComposerFields />);
  await page.getByRole("textbox", { name: "Message editor", exact: true }).fill("Typed live draft");
  const job = await generate("Message");
  expect(job.input.text).toBe("Typed live draft");
  await done(job, "Polished message");
  await button("Apply", "Message").click();
  await expect
    .element(page.getByRole("textbox", { name: "Message editor", exact: true }))
    .toHaveValue("Polished message");
  await button("Undo AI edit", "Message").click();
  const canceled = await generate("Message");
  await button("Cancel", "Message").click();
  await done(canceled, "Late message");
  await expect
    .element(page.getByRole("textbox", { name: "Message editor", exact: true }))
    .toHaveValue("Typed live draft");
});

const panelProps: PluginScreenProps = {
  host: { id: "host-a", label: "Host A" },
  theme: { colors: lightTheme.colors },
  params: {},
  layout: { compact: false, platform: "web" },
  openScreen: ignore,
};
function panel(children: ReactNode) {
  return (
    <PluginRpcProvider invoke={invoke} subscribe={subscribe}>
      {children}
    </PluginRpcProvider>
  );
}
test("actual workbench board fields update only their drafts, cancel and undo through public RPC", async () => {
  const stamp = "2026-12-12T00:00:00Z";
  const board = hydratedBoard.parse({
    board: {
      id: "board",
      name: "Existing board",
      description: "Existing description",
      isDefault: true,
      viewMode: "lanes",
      density: "compact",
      filter: {},
      revision: 1,
      createdAt: stamp,
      updatedAt: stamp,
    },
    columns: [],
    summary: { totalItems: 0, running: 0, needsAttention: 0, review: 0, done: 0 },
  });
  methods.set("boards.list", [board.board]);
  methods.set("boards.get", board);
  mount(panel(<BoardsPanel {...panelProps} />));
  await expect
    .element(page.getByRole("textbox", { name: "看板说明", exact: true }))
    .toHaveValue("Existing description");
  await page.getByRole("textbox", { name: "卡片标题", exact: true }).fill("Current card");
  await done(await generate("卡片标题"), "Better card");
  await button("Apply", "卡片标题").click();
  await expect
    .element(page.getByRole("textbox", { name: "卡片标题", exact: true }))
    .toHaveValue("Better card");
  await button("Undo AI edit", "卡片标题").click();
  const canceled = await generate("看板名称");
  await button("Cancel", "看板名称").click();
  await done(canceled, "Late board name");
  await expect
    .element(page.getByRole("textbox", { name: "卡片标题", exact: true }))
    .toHaveValue("Current card");
  await expect
    .element(page.getByRole("textbox", { name: "看板说明", exact: true }))
    .toHaveValue("Existing description");
  expect(
    invoke.mock.calls.some(([method]) => method === "boards.mutate" || method === "boards.create"),
  ).toBe(false);
});
test("actual companion task fields apply and undo, with task context and no command dispatch", async () => {
  const state = companionStateSchema.parse({
    version: 1,
    revision: 0,
    companions: [],
    tasks: [],
    watches: [],
    drafts: [],
    reviews: [],
    sideChats: [],
    handoffs: [],
    maintenance: [],
    archiveBatches: [],
    signals: [],
    processedTurns: [],
    routing: { profiles: [] },
    lifecycle: defaultLifecycleConfig,
  });
  methods.set("companion.snapshot", state);
  methods.set("companion.pets", { pets: [], selectedId: "builtin" });
  mount(panel(<CompanionPanel {...panelProps} />));
  await page.getByRole("textbox", { name: "任务或侧聊标题", exact: true }).fill("Current task");
  await page
    .getByRole("textbox", { name: "任务说明与返工意见", exact: true })
    .fill("Original task instructions");
  const job = await generate("任务说明与返工意见");
  expect(job.input).toMatchObject({
    text: "Original task instructions",
    context: { purpose: "Companion task", sessionTitle: "Current task" },
  });
  await done(job, "Better task instructions");
  await button("Apply", "任务说明与返工意见").click();
  await expect
    .element(page.getByRole("textbox", { name: "任务说明与返工意见", exact: true }))
    .toHaveValue("Better task instructions");
  await button("Undo AI edit", "任务说明与返工意见").click();
  const canceled = await generate("任务或侧聊标题");
  await button("Cancel", "任务或侧聊标题").click();
  await done(canceled, "Late title");
  await expect
    .element(page.getByRole("textbox", { name: "任务或侧聊标题", exact: true }))
    .toHaveValue("Current task");
  expect(invoke.mock.calls.some(([method]) => method === "companion.command")).toBe(false);
});
