// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import React, { useCallback, useMemo, useRef, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import ts from "typescript";
import { afterEach, expect, test, vi } from "vitest";
import {
  CLIENT_SLASH_COMMANDS,
  resolveClientSlashCommand,
} from "@/client-slash-commands";
import { useAgentAutocomplete } from "@/hooks/use-agent-autocomplete";
import { isImeComposingKeyboardEvent } from "@/utils/keyboard-ime";
import { resolveMessageInputEnterAction } from "./input/state";
import { useLarkRelayQueueEditor } from "./use-lark-relay-queue-editor";
import type { LarkRelayQueueEditorPorts } from "./lark-relay-queue-editor";
import type { MessagePayload } from "./types";

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => null,
  useHostRuntimeIsConnected: () => false,
}));
vi.mock("@/agent-commands", () => ({
  useAutocompleteCommands: () => ({
    commands: [],
    isLoading: false,
    isError: false,
    error: null,
  }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: { sessions: object }) => unknown) =>
    selector({ sessions: {} }),
}));

afterEach(cleanup);

// Exercise the saved composer callbacks and input key dispatch with the real
// autocomplete/editor hooks, without mounting the unrelated voice/workspace UI.
function readSource(path: string) {
  return ts.createSourceFile(
    path,
    readFileSync(new URL(path, import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
}
const composer = readSource("./index.tsx");
const actions = readSource("./use-lark-relay-queue-actions.ts");
const input = readSource("./input/input.tsx");

function findNode(
  source: ts.SourceFile,
  match: (node: ts.Node) => boolean
): ts.Node {
  let found: ts.Node | undefined;
  function visit(node: ts.Node) {
    if (match(node)) found = node;
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (!found) throw new Error(`Missing source node in ${source.fileName}`);
  return found;
}

function initializer(source: ts.SourceFile, name: string): ts.Expression {
  const declaration = findNode(
    source,
    (node) =>
      ts.isVariableDeclaration(node) && node.name.getText(source) === name
  ) as ts.VariableDeclaration;
  if (!declaration.initializer) throw new Error(`Missing initializer: ${name}`);
  return declaration.initializer;
}

function evaluate<T>(node: ts.Node, context: Record<string, unknown>): T {
  const javascript = ts.transpile(`(${node.getText()})`, {
    target: ts.ScriptTarget.ESNext,
    jsx: ts.JsxEmit.React,
  });
  return runInNewContext(javascript, context) as T;
}

const runCommandNode = initializer(composer, "runClientSlashCommand");
const autocompleteConfigurationNode = initializer(
  composer,
  "autocompleteConfiguration"
);
const submitNode = initializer(composer, "handleSubmit");
const submitEditNode = initializer(actions, "submit");
const pointerSelectNode = initializer(composer, "onSelect");
const queueProp = findNode(
  composer,
  (node) => ts.isJsxAttribute(node) && node.name.getText(composer) === "onQueue"
) as ts.JsxAttribute;
const queueExpression = (queueProp.initializer as ts.JsxExpression).expression!;
const desktopDispatchNode = findNode(
  input,
  (node) =>
    ts.isFunctionDeclaration(node) &&
    node.name?.text === "handleDesktopKeyPressImpl"
);
const desktopDispatch = evaluate<
  (
    event: { nativeEvent: KeyboardEvent; preventDefault: () => void },
    context: Record<string, unknown>
  ) => void
>(desktopDispatchNode, {
  isImeComposingKeyboardEvent,
  resolveMessageInputEnterAction,
});

function harness(mutate?: LarkRelayQueueEditorPorts<string>["mutate"]) {
  const archive = vi.fn(async () => {});
  const clearDraft = vi.fn();
  const clearAttachments = vi.fn();
  const resetSuppression = vi.fn();
  const send = vi.fn();
  const queue = vi.fn();
  const mutations = vi.fn<LarkRelayQueueEditorPorts<string>["mutate"]>(
    mutate ??
      (async () => ({
        error: null,
        editToken: "lease",
        expiresAt: "2026-12-02T12:00:00Z",
      }))
  );
  let current!: ReturnType<typeof useLarkRelayQueueEditor<string>>;
  let runCommand!: (command: (typeof CLIENT_SLASH_COMMANDS)[number]) => boolean;
  function Harness() {
    const [text, setText] = useState("previous draft");
    current = useLarkRelayQueueEditor("host", "agent", {
      mutate: mutations,
      readDraft: () => text,
      showEdit: setText,
      restoreDraft: setText,
      publishStatus: () => {},
      scheduleRenewal: () => () => {},
      failureMessage: () => "Failed",
    });
    const { editor, state } = current;
    const larkQueue = {
      isEditing: state.editing !== null,
      blocksSubmit: state.editing !== null || state.pending,
    };
    const textarea = useRef<HTMLTextAreaElement>(null);
    const snapshot = useCallback(
      () => ({
        text: textarea.current!.value,
        selection: {
          start: textarea.current!.selectionStart,
          end: textarea.current!.selectionEnd,
        },
      }),
      []
    );
    const messageInputRef = {
      current: {
        focus: () => textarea.current?.focus(),
        blur: () => textarea.current?.blur(),
        getInputSnapshot: snapshot,
      },
    };
    runCommand = evaluate(runCommandNode, {
      useCallback,
      handlesClientCommands: true,
      larkQueue,
      blurOnSubmit: true,
      onClientSlashCommand: archive,
      messageInputRef,
      clearDraft,
      replaceUserInput: setText,
      setSelectedAttachments: clearAttachments,
      resetSuppression,
      setSendError: () => {},
      setIsProcessing: () => {},
    });
    const autocomplete = useAgentAutocomplete({
      ...evaluate<
        Omit<
          Parameters<typeof useAgentAutocomplete>[0],
          "userInput" | "cursorIndex"
        >
      >(autocompleteConfigurationNode, {
        useMemo,
        replaceUserInput: setText,
        serverId: "host",
        agentId: "agent",
        commandDraft: undefined,
        pluginClientSlashCommands: [],
        buildOutgoingAttachments: () => [],
        attachments: [],
        larkQueue,
        runClientSlashCommand: runCommand,
        messageInputRef,
      }),
      userInput: text,
      cursorIndex: text.length,
      onAutocompleteApplied: () => messageInputRef.current.focus(),
    });
    const pointerSelect = evaluate<
      (option: (typeof autocomplete.options)[number]) => void
    >(pointerSelectNode, {
      useCallback,
      selectOption: autocomplete.onSelectOption,
      inputRef: messageInputRef,
    });
    const submit = evaluate<(payload: MessagePayload) => void>(submitNode, {
      useCallback,
      submitLarkQueueEdit: evaluate(submitEditNode, { useCallback, editor }),
      submitEditedQueuedMessage: () => false,
      attachments: [],
      buildOutgoingAttachments: () => [],
      resolveClientSlashCommand,
      runClientSlashCommand: runCommand,
      runComposerClientCommand: (text: string, hasAttachments: boolean) => {
        const command = resolveClientSlashCommand({ text, hasAttachments });
        return command ? runCommand(command) : false;
      },
      blurOnSubmit: true,
      messageInputRef,
      sendMessageWithContent: send,
    });
    const onQueue = evaluate(queueExpression, {
      larkQueue,
      supportsQueue: true,
      handleQueue: queue,
    });
    const onChange = useCallback(
      (event: React.ChangeEvent<HTMLTextAreaElement>) => {
        setText(event.target.value);
      },
      [setText]
    );
    const save = useCallback(() => {
      submit({ text, attachments: [], cwd: "" });
    }, [submit, text]);
    const onKeyDown = useCallback(
      (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
        desktopDispatch(event, {
          onKeyPressCallback: autocomplete.onKeyPress,
          input: snapshot(),
          submitOnEnter: true,
          isAgentRunning: true,
          onQueue,
          isSubmitDisabled: false,
          isSubmitLoading: state.pending,
          disabled: false,
          handleAlternateSendAction: queue,
          handleDefaultSendAction: save,
        });
      },
      [autocomplete.onKeyPress, snapshot, onQueue, state.pending, save]
    );
    const onSelect = useCallback(
      (event: React.MouseEvent<HTMLButtonElement>) => {
        const option = autocomplete.options.find(
          (candidate) => candidate.id === event.currentTarget.dataset.command
        );
        if (option) pointerSelect(option);
      },
      [autocomplete.options, pointerSelect]
    );
    return (
      <div>
        <textarea
          ref={textarea}
          value={text}
          onChange={onChange}
          onKeyDown={onKeyDown}
        />
        <button type="button" onClick={save}>
          Save
        </button>
        {autocomplete.options.map((option) => (
          <button
            type="button"
            key={option.id}
            data-command={option.id}
            onClick={onSelect}
          >
            {option.label}
          </button>
        ))}
        <p role="alert">{state.error}</p>
      </div>
    );
  }
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>
  );
  const textarea = view.container.querySelector("textarea")!;
  const replace = (text: string) =>
    fireEvent.change(textarea, { target: { value: text } });
  return {
    ...view,
    textarea,
    replace,
    current: () => current,
    runCommand: (command: (typeof CLIENT_SLASH_COMMANDS)[number]) =>
      runCommand(command),
    archive,
    clearDraft,
    clearAttachments,
    resetSuppression,
    send,
    queue,
    mutations,
    begin: async () => {
      await act(async () =>
        current.editor.begin({
          botId: "bot",
          messageId: "message",
          text: "queued text",
        })
      );
    },
  };
}

const selections = [
  { name: "pointer", pointer: true },
  { name: "Enter" },
  { name: "Cmd+Enter", metaKey: true },
  { name: "Ctrl+Enter", ctrlKey: true },
  { name: "Shift+Enter", shiftKey: true },
] as const;

test.each(
  CLIENT_SLASH_COMMANDS.flatMap((command) =>
    selections.map((selection) => ({
      command,
      selection,
    }))
  )
)(
  "$command.name $selection.name completes edit text without executing, then saves",
  async ({ command, selection }) => {
    const h = harness();
    await h.begin();
    h.replace(`/${command.name}`);
    if ("pointer" in selection)
      fireEvent.click(h.getByRole("button", { name: `/${command.name}` }));
    else fireEvent.keyDown(h.textarea, { key: "Enter", ...selection });
    expect(h.archive).not.toHaveBeenCalled();
    expect(h.clearDraft).not.toHaveBeenCalled();
    expect(h.clearAttachments).not.toHaveBeenCalled();
    expect(h.resetSuppression).not.toHaveBeenCalled();
    expect(h.textarea.value).toBe(`/${command.name} `);
    expect(h.current().editor.blocksSubmit()).toBe(true);
    expect(h.mutations).toHaveBeenCalledTimes(1);

    await act(async () =>
      fireEvent.keyDown(h.textarea, { key: "Enter", ctrlKey: true })
    );
    expect(h.mutations).toHaveBeenLastCalledWith({
      agentId: "agent",
      action: {
        type: "save",
        botId: "bot",
        messageId: "message",
        token: "lease",
        text: `/${command.name} `,
      },
    });
    expect(h.textarea.value).toBe("previous draft");
    expect(h.archive).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.queue).not.toHaveBeenCalled();
  }
);

test.each(CLIENT_SLASH_COMMANDS)(
  "$name can be saved literally without accepting autocomplete",
  async (command) => {
    const h = harness();
    await h.begin();
    h.replace(`/${command.name}`);
    await act(async () =>
      fireEvent.click(h.getByRole("button", { name: "Save" }))
    );
    expect(h.mutations).toHaveBeenLastCalledWith({
      agentId: "agent",
      action: {
        type: "save",
        botId: "bot",
        messageId: "message",
        token: "lease",
        text: `/${command.name}`,
      },
    });
    expect(h.textarea.value).toBe("previous draft");
    expect(h.archive).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.queue).not.toHaveBeenCalled();
  }
);

test("failed literal command save preserves text and retries without archiving or sending", async () => {
  let failSave = true;
  const h = harness(async ({ action }) => {
    if (action.type === "save" && failSave)
      return { error: "Invalid or expired edit lease" };
    return {
      error: null,
      editToken: "lease",
      expiresAt: "2026-12-02T12:00:00Z",
    };
  });
  await h.begin();
  h.replace("/exit");
  fireEvent.keyDown(h.textarea, { key: "Enter", metaKey: true });
  await act(async () =>
    fireEvent.keyDown(h.textarea, { key: "Enter", metaKey: true })
  );
  expect(h.textarea.value).toBe("/exit ");
  expect(h.getByRole("alert").textContent).toBe(
    "Invalid or expired edit lease"
  );
  expect(h.current().editor.blocksSubmit()).toBe(true);
  failSave = false;
  await act(async () =>
    fireEvent.keyDown(h.textarea, { key: "Enter", metaKey: true })
  );
  expect(
    h.mutations.mock.calls.map(([request]) => request.action.type)
  ).toEqual(["edit", "save", "save"]);
  expect(h.textarea.value).toBe("previous draft");
  expect(h.archive).not.toHaveBeenCalled();
  expect(h.send).not.toHaveBeenCalled();
  expect(h.queue).not.toHaveBeenCalled();
});

test.each(CLIENT_SLASH_COMMANDS)(
  "$name callback is blocked during acquisition and editing, restored after cancel",
  async (command) => {
    let acquire!: (
      result: Awaited<ReturnType<LarkRelayQueueEditorPorts<string>["mutate"]>>
    ) => void;
    const h = harness(async ({ action }) =>
      action.type === "edit"
        ? new Promise((resolve) => {
            acquire = resolve;
          })
        : { error: null }
    );
    let beginning!: Promise<void>;
    act(() => {
      beginning = h
        .current()
        .editor.begin({
          botId: "bot",
          messageId: "message",
          text: "queued text",
        });
    });
    expect(h.current().state.pending).toBe(true);
    expect(h.runCommand(command)).toBe(false);
    h.replace(`/${command.name}`);
    fireEvent.click(h.getByRole("button", { name: `/${command.name}` }));
    expect(h.textarea.value).toBe(`/${command.name} `);
    expect(h.archive).not.toHaveBeenCalled();
    await act(async () => {
      acquire({
        error: null,
        editToken: "lease",
        expiresAt: "2026-12-02T12:00:00Z",
      });
      await beginning;
    });
    expect(h.runCommand(command)).toBe(false);
    await act(async () => h.current().editor.cancel());
    await act(async () => {
      expect(h.runCommand(command)).toBe(true);
    });
    expect(h.archive).toHaveBeenCalledWith(command);
    expect(h.clearDraft).toHaveBeenCalledWith("sent");
    expect(h.textarea.value).toBe("");
  }
);

test.each(
  CLIENT_SLASH_COMMANDS.flatMap((command) =>
    selections.map((selection) => ({
      command,
      selection,
    }))
  )
)(
  "ordinary $command.name $selection.name retains immediate execution",
  async ({ command, selection }) => {
    const h = harness();
    h.replace(`/${command.name}`);
    await act(async () => {
      if ("pointer" in selection)
        fireEvent.click(h.getByRole("button", { name: `/${command.name}` }));
      else fireEvent.keyDown(h.textarea, { key: "Enter", ...selection });
    });
    expect(h.archive).toHaveBeenCalledWith(command);
    expect(h.clearDraft).toHaveBeenCalledWith("sent");
    expect(h.textarea.value).toBe("");
    expect(h.mutations).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.queue).not.toHaveBeenCalled();
  }
);

test("command/autocomplete hooks read the relay state only after its creation", () => {
  const larkQueueNode = initializer(composer, "larkQueue");
  expect(runCommandNode.pos).toBeGreaterThan(larkQueueNode.pos);
  expect(autocompleteConfigurationNode.pos).toBeGreaterThan(larkQueueNode.pos);
});
