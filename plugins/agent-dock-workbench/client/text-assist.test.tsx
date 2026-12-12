import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TextAssistField } from "./text-assist.js";
import type { AssistResult } from "../shared/creative.js";

const transport = vi.hoisted(() => ({
  state: vi.fn(),
  subscriptions: [] as {
    input: unknown;
    event: (event: unknown) => void;
    release: ReturnType<typeof vi.fn>;
  }[],
}));
vi.mock("react-native", () => ({
  View: "View",
  Text: "Text",
  TextInput: "TextInput",
  Pressable: "Pressable",
}));
vi.mock("@getpaseo/plugin/client", async () => {
  const hooks = await import("react");
  return {
    useRpc: () => transport.state,
    useSubscription: (_contract: unknown, request: unknown, event: (event: unknown) => void) => {
      const callback = hooks.useRef(event);
      callback.current = event;
      hooks.useEffect(() => {
        const release = vi.fn();
        transport.subscriptions.push({
          input: request,
          event: (data) => callback.current(data),
          release,
        });
        return release;
      }, [request, callback]);
      return { status: "live" };
    },
  };
});
let renderer: ReactTestRenderer;
const colors = {
  foreground: "#111",
  foregroundMuted: "#555",
  border: "#888",
  surface0: "#fff",
  statusDanger: "#900",
};
const result = (text: string): AssistResult => ({ text, model: "test", truncated: false });
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  transport.subscriptions.length = 0;
  transport.state.mockResolvedValue({ configured: true });
});
afterEach(async () => {
  if (renderer) await act(async () => renderer.unmount());
  vi.unstubAllGlobals();
});
function input(label = "Current prompt") {
  return renderer.root
    .findAllByType("TextInput" as never)
    .find((node) => node.props.accessibilityLabel === label)!;
}
async function press(label: string) {
  await act(async () => {
    const button = renderer.root
      .findAllByType("Pressable" as never)
      .find((node) => node.props.accessibilityLabel === label)!;
    expect(button.props.disabled).not.toBe(true);
    button.props.onPress();
  });
}
async function mount() {
  function Form() {
    const [value, setValue] = React.useState("Original {{order_id}}");
    const [other, setOther] = React.useState("Other field");
    const context = React.useCallback(() => ({ purpose: "Task", sessionTitle: other }), [other]);
    return (
      <>
        <TextAssistField
          label="Current prompt"
          value={value}
          onChangeText={setValue}
          mode="prompt_optimize"
          context={context}
          colors={colors}
          resetKey="record-1"
        />
        <TextAssistField
          label="Other prompt"
          value={other}
          onChangeText={setOther}
          mode="prompt_write"
          colors={colors}
          resetKey="record-1"
        />
      </>
    );
  }
  await act(async () => {
    renderer = create(<Form />);
  });
}
test("applies to the actual current field, with context, multi-step field-local undo", async () => {
  await mount();
  await press("AI assist: Current prompt");
  await press("Generate: Current prompt");
  expect(transport.subscriptions[0]!.input).toMatchObject({
    text: "Original {{order_id}}",
    context: { field: "Current prompt", purpose: "Task", sessionTitle: "Other field" },
  });
  await act(async () =>
    transport.subscriptions[0]!.event({ type: "done", result: result("First {{order_id}}") }),
  );
  expect(input().props.value).toBe("Original {{order_id}}");
  await press("Apply: Current prompt");
  expect(input().props.value).toBe("First {{order_id}}");
  await press("AI assist: Current prompt");
  await press("Generate: Current prompt");
  await act(async () =>
    transport.subscriptions[1]!.event({ type: "done", result: result("Second {{order_id}}") }),
  );
  await press("Apply: Current prompt");
  await press("Undo AI edit: Current prompt");
  expect(input().props.value).toBe("First {{order_id}}");
  await press("Undo AI edit: Current prompt");
  expect(input().props.value).toBe("Original {{order_id}}");
  expect(input("Other prompt").props.value).toBe("Other field");
});
test("cancel releases the request and late completion never updates the field", async () => {
  await mount();
  await press("AI assist: Current prompt");
  await press("Generate: Current prompt");
  const job = transport.subscriptions[0]!;
  await press("Cancel: Current prompt");
  expect(job.release).toHaveBeenCalledOnce();
  await act(async () => job.event({ type: "done", result: result("Late") }));
  expect(input().props.value).toBe("Original {{order_id}}");
  expect(
    renderer.root
      .findAllByType("Pressable" as never)
      .some((node) => node.props.accessibilityLabel === "Apply: Current prompt"),
  ).toBe(false);
});
test("manual edits during generation or preview cannot be overwritten", async () => {
  await mount();
  await press("AI assist: Current prompt");
  await press("Generate: Current prompt");
  await act(async () => input().props.onChangeText("Newer manual draft"));
  await act(async () =>
    transport.subscriptions[0]!.event({ type: "done", result: result("Old response") }),
  );
  expect(input().props.value).toBe("Newer manual draft");
  expect(
    renderer.root
      .findAllByType("Pressable" as never)
      .some((node) => node.props.accessibilityLabel === "Apply: Current prompt"),
  ).toBe(false);
});
