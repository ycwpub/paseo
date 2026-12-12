// @vitest-environment jsdom
import { createElement, type ReactNode, type ChangeEvent } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { PetsPanel } from "../../client/pets.js";
import { WebPetFloat } from "../../client/web.js";

const transport = vi.hoisted(() => ({ methods: new Map<string, ReturnType<typeof vi.fn>>() }));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => transport.methods.get(contract.name),
}));
interface Props {
  children?: ReactNode;
  accessibilityLabel?: string;
  onPress?: () => void;
  disabled?: boolean;
  value?: string;
  onChangeText?: (value: string) => void;
  source?: { uri: string };
  onError?: () => void;
}
vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  View: ({ children }: Props) => createElement("div", {}, children),
  ScrollView: ({ children }: Props) => createElement("div", {}, children),
  Text: ({ children }: Props) => createElement("span", {}, children),
  Image: ({ source, accessibilityLabel, onError }: Props) =>
    createElement("img", { src: source?.uri, alt: accessibilityLabel, onError }),
  Pressable: ({ children, accessibilityLabel, onPress, disabled }: Props) =>
    createElement(
      "button",
      { type: "button", "aria-label": accessibilityLabel, onClick: onPress, disabled },
      children,
    ),
  TextInput: ({ value, onChangeText, accessibilityLabel }: Props) =>
    createElement("input", {
      value,
      "aria-label": accessibilityLabel,
      onChange: (event: ChangeEvent<HTMLInputElement>) => onChangeText?.(event.target.value),
    }),
  PanResponder: { create: () => ({ panHandlers: {} }) },
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  AgentChat: ({ agentId }: { agentId: string }) =>
    createElement("div", { "data-testid": "native-chat" }, agentId),
  SidebarRow: () => null,
}));
const props: PluginScreenProps = {
  host: { id: "pets-test", label: "Test" },
  layout: { compact: false, platform: "web" },
  params: {},
  openScreen: vi.fn(),
  theme: {
    colors: {
      surface0: "#fff",
      surface1: "#eee",
      surface2: "#ddd",
      border: "#888",
      foreground: "#000",
      foregroundMuted: "#333",
      accent: "#008",
      accentForeground: "#fff",
      statusSuccess: "#080",
      statusWarning: "#880",
      statusDanger: "#800",
    },
  },
};
const pet = {
  id: "coder",
  name: "Coder",
  columns: 8,
  rows: 9,
  cellWidth: 10,
  cellHeight: 10,
  frameCounts: [6, 8, 8, 4, 5, 8, 6, 6, 6],
  mime: "image/png",
  previewMime: "image/png",
  previewVersion: "a".repeat(64),
};
function setup() {
  const pets = vi.fn().mockResolvedValue({ selectedId: "coder", pets: [pet] });
  const download = vi.fn().mockResolvedValue({ selectedId: "builtin", pets: [pet] });
  const preview = vi.fn().mockResolvedValue({ selectedId: "coder", pets: [pet] });
  transport.methods.set("companion.pets", pets);
  transport.methods.set("companion.pet_download", download);
  transport.methods.set("companion.pet_preview", preview);
  transport.methods.set(
    "companion.pet_catalog",
    vi
      .fn()
      .mockResolvedValue([
        { id: "coder", packageId: "coder", name: "Coder", bytes: 1024, sha256: "b".repeat(64) },
      ]),
  );
  transport.methods.set(
    "companion.pet_asset",
    vi.fn().mockResolvedValue({ dataUri: "data:image/png;base64,aGVsbG8=" }),
  );
  transport.methods.set(
    "companion.snapshot",
    vi.fn().mockResolvedValue({
      mainAgentId: "main",
      companions: [{ agentId: "main", name: "Milo" }],
      tasks: [{ state: "needs_user" }],
    }),
  );
  return { pets, download, preview };
}
beforeEach(() => {
  class Pointer extends MouseEvent {
    pointerId: number;
    pointerType: string;
    constructor(type: string, options: PointerEventInit) {
      super(type, options);
      this.pointerId = options.pointerId ?? 1;
      this.pointerType = options.pointerType ?? "mouse";
    }
  }
  vi.stubGlobal("PointerEvent", Pointer);
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  transport.methods.clear();
  vi.unstubAllGlobals();
});
test("floating sprite drags, persists host-scoped position, clamps on resize and suppresses drag clicks", () => {
  const press = vi.fn();
  const view = render(
    createElement(
      WebPetFloat,
      { hostId: "one", label: "Pet", bubble: "Hello", onPress: press },
      createElement("span", {}, "cat"),
    ),
  );
  const sprite = screen.getByRole("button", { name: "Pet" });
  const root = screen.getByTestId("pet-float");
  const capture = vi.fn(),
    release = vi.fn();
  sprite.setPointerCapture = capture;
  sprite.releasePointerCapture = release;
  fireEvent.pointerDown(sprite, { pointerId: 3, clientX: 950, clientY: 400, button: 0 });
  fireEvent.pointerMove(root, { pointerId: 3, clientX: 650, clientY: 200 });
  fireEvent.pointerUp(root, { pointerId: 3, clientX: 650, clientY: 200 });
  fireEvent.click(sprite);
  expect(press).not.toHaveBeenCalled();
  expect(capture).toHaveBeenCalledWith(3);
  expect(release).toHaveBeenCalledWith(3);
  const left = root.style.left;
  expect(localStorage.getItem("paseo:pet-position:one")).not.toBeNull();
  view.unmount();
  render(
    createElement(WebPetFloat, { hostId: "one", label: "Pet", bubble: "Hello", onPress: press }),
  );
  expect(screen.getByTestId("pet-float").style.left).toBe(left);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 180 });
  fireEvent(window, new Event("resize"));
  expect(Number.parseFloat(screen.getByTestId("pet-float").style.left)).toBeLessThanOrEqual(76);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
});
test("hover and keyboard focus show speech; non-left and canceled gestures never open chat", () => {
  const press = vi.fn();
  render(
    createElement(WebPetFloat, {
      hostId: "two",
      label: "Pet",
      bubble: "Waiting for you",
      onPress: press,
    }),
  );
  const sprite = screen.getByRole("button", { name: "Pet" }),
    root = screen.getByTestId("pet-float");
  expect(screen.queryByRole("status")).toBeNull();
  fireEvent.pointerEnter(root);
  expect(screen.getByRole("status").textContent).toBe("Waiting for you");
  fireEvent.pointerLeave(root);
  fireEvent.focus(sprite);
  expect(screen.getByRole("status")).toBeTruthy();
  fireEvent.blur(sprite);
  fireEvent.pointerDown(sprite, { pointerId: 4, button: 2 });
  fireEvent.pointerMove(root, { pointerId: 4, clientX: 10, clientY: 10 });
  expect(localStorage.getItem("paseo:pet-position:two")).toBeNull();
  fireEvent.pointerDown(sprite, { pointerId: 5, button: 0, clientX: 600, clientY: 300 });
  fireEvent.pointerMove(root, { pointerId: 5, clientX: 650, clientY: 350 });
  fireEvent.pointerCancel(root, { pointerId: 5 });
  fireEvent.click(sprite);
  expect(press).not.toHaveBeenCalled();
});
test("catalog download and preview file import require visible confirmation", async () => {
  const { download, preview } = setup();
  render(createElement(PetsPanel, props));
  fireEvent.click(await screen.findByRole("button", { name: "下载 Coder" }));
  expect(download).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "确认执行" }));
  await waitFor(() => expect(download).toHaveBeenCalledWith({ id: "coder", confirmed: true }));
  await waitFor(() =>
    expect(screen.getByLabelText("导入预览 Coder").hasAttribute("disabled")).toBe(false),
  );
  const file = new File([new Uint8Array([137, 80, 78, 71])], "preview.png", { type: "image/png" });
  fireEvent.change(screen.getByLabelText("导入预览 Coder"), { target: { files: [file] } });
  await screen.findByRole("button", { name: "确认执行" });
  expect(preview).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "确认执行" }));
  await waitFor(() =>
    expect(preview).toHaveBeenCalledWith({ id: "coder", imageBase64: "iVBORw==", confirmed: true }),
  );
});
test("selected sprite opens native chat and refuses unsafe sprite and preview URLs", async () => {
  setup();
  transport.methods
    .get("companion.pet_asset")!
    .mockResolvedValue({ dataUri: "https://evil.example/track.png" });
  render(createElement(PetsPanel, props));
  const sprite = await screen.findByRole("button", { name: "与伙伴 Milo 对话" });
  fireEvent.pointerEnter(screen.getByTestId("pet-float"));
  expect(screen.getByRole("status").textContent).toContain("等待");
  fireEvent.click(sprite);
  expect((await screen.findByTestId("native-chat")).textContent).toBe("main");
  await waitFor(() => expect(document.querySelectorAll("img")).toHaveLength(0));
});
test("ZIP import and deletion are confirmed, failures are visible and retryable", async () => {
  const { pets } = setup();
  render(createElement(PetsPanel, props));
  await screen.findByRole("button", { name: "使用 Coder" });
  fireEvent.change(screen.getByLabelText("导入宠物 ZIP"), {
    target: { files: [new File(["zip"], "cat.zip")] },
  });
  fireEvent.click(await screen.findByRole("button", { name: "确认执行" }));
  await waitFor(() =>
    expect(pets).toHaveBeenCalledWith({ action: "import", archiveBase64: "emlw", confirmed: true }),
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "删除 Coder" }).hasAttribute("disabled")).toBe(false),
  );
  pets.mockRejectedValueOnce(new Error("Disk full"));
  fireEvent.click(screen.getByRole("button", { name: "删除 Coder" }));
  fireEvent.click(screen.getByRole("button", { name: "确认执行" }));
  await screen.findByText("Disk full");
  expect(pets).toHaveBeenCalledWith({ action: "delete", id: "coder", confirmed: true });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "刷新宠物" }).hasAttribute("disabled")).toBe(false),
  );
});
test("keyboard moves remain host scoped; malformed storage and tiny viewports stay usable", () => {
  localStorage.setItem("paseo:pet-position:key", "not-json");
  const press = vi.fn();
  render(
    createElement(WebPetFloat, { hostId: "key", label: "Pet", bubble: "Hello", onPress: press }),
  );
  const sprite = screen.getByRole("button", { name: "Pet" }),
    root = screen.getByTestId("pet-float");
  const x = Number.parseFloat(root.style.left);
  fireEvent.keyDown(sprite, { key: "ArrowLeft" });
  expect(Number.parseFloat(root.style.left)).toBe(x - 16);
  expect(localStorage.getItem("paseo:pet-position:other")).toBeNull();
  fireEvent.keyDown(sprite, { key: "Enter" });
  fireEvent.click(sprite);
  expect(press).toHaveBeenCalledOnce();
});
test("invalid preview types and canceled confirmation never mutate", async () => {
  const { download, preview } = setup();
  render(createElement(PetsPanel, props));
  await screen.findByLabelText("导入预览 Coder");
  fireEvent.change(screen.getByLabelText("导入预览 Coder"), {
    target: { files: [new File(["<svg/>"], "preview.svg", { type: "image/svg+xml" })] },
  });
  await screen.findByText("请选择大小合适的 ZIP / PNG / WebP 文件");
  expect(preview).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "下载 Coder" }));
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(download).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "确认执行" })).toBeNull();
});
test("switching pets ignores a late asset response from the previous selection", async () => {
  const { pets } = setup();
  const other = { ...pet, id: "other", name: "Other", previewMime: undefined };
  pets.mockImplementation(async (input) => ({
    pets: [pet, other],
    selectedId: input.action === "select" ? input.id : "coder",
  }));
  let resolveOld: (value: { dataUri: string }) => void = () => {};
  transport.methods.get("companion.pet_asset")!.mockImplementation((input) =>
    input.id === "coder" && input.kind === "spritesheet"
      ? new Promise((resolve) => {
          resolveOld = resolve;
        })
      : Promise.resolve({ dataUri: "data:image/png;base64,bmV3" }),
  );
  render(createElement(PetsPanel, props));
  fireEvent.click(await screen.findByRole("button", { name: "使用 Other" }));
  await waitFor(() =>
    expect(screen.getByAltText("Other 精灵").getAttribute("src")).toBe(
      "data:image/png;base64,bmV3",
    ),
  );
  await act(async () => resolveOld({ dataUri: "data:image/png;base64,b2xk" }));
  expect(screen.queryByAltText("Coder 精灵")).toBeNull();
  expect(screen.getByAltText("Other 精灵").getAttribute("src")).toBe("data:image/png;base64,bmV3");
});
test("an in-flight refresh cannot overwrite a newly selected pet", async () => {
  const { pets } = setup();
  let resolveList: (value: unknown) => void = () => {};
  pets.mockImplementation((input) =>
    input.action === "list"
      ? new Promise((resolve) => {
          resolveList = resolve;
        })
      : Promise.resolve({ selectedId: "builtin", pets: [pet] }),
  );
  render(createElement(PetsPanel, props));
  fireEvent.click(screen.getByRole("button", { name: "使用内置伙伴" }));
  await screen.findByRole("button", { name: "使用 Coder" });
  await act(async () => resolveList({ selectedId: "coder", pets: [pet] }));
  expect(screen.queryByText("Coder · 使用中")).toBeNull();
});
