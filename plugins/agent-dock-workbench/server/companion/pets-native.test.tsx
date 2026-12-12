import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, test, vi } from "vitest";
import type { PluginClientContext, PluginScreenProps } from "@getpaseo/plugin/client";
import { CompanionPetOverlay, PetsPanel, contributePets } from "../../client/pets.js";
const transport = vi.hoisted(() => ({ methods: new Map<string, ReturnType<typeof vi.fn>>() }));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => transport.methods.get(contract.name),
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: "View",
  Text: "Text",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  TextInput: "TextInput",
  Image: "Image",
  PanResponder: { create: (handlers: unknown) => ({ panHandlers: { handlers } }) },
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  AgentChat: "NativeChat",
  SidebarRow: "SidebarRow",
}));
const props: PluginScreenProps = {
  host: { id: "native", label: "Remote Linux" },
  layout: { compact: true, platform: "ios" },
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
function setup() {
  const pets = vi.fn().mockResolvedValue({ selectedId: "builtin", pets: [] });
  transport.methods.set("companion.pets", pets);
  transport.methods.set(
    "companion.snapshot",
    vi.fn().mockResolvedValue({
      mainAgentId: "main",
      companions: [{ agentId: "main", name: "Milo" }],
      tasks: [],
    }),
  );
  transport.methods.set("companion.pet_asset", vi.fn());
  transport.methods.set("companion.pet_catalog", vi.fn().mockResolvedValue([]));
  transport.methods.set("companion.pet_download", vi.fn());
  transport.methods.set("companion.pet_preview", vi.fn());
  return { pets };
}
afterEach(() => {
  transport.methods.clear();
  vi.unstubAllGlobals();
});
test("native import is a confirmed daemon path and sprite opens actual native agent navigation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { pets } = setup();
  let renderer: ReactTestRenderer;
  const openAgent = vi.fn();
  const navigation = { openAgent, openWorkspace: vi.fn() };
  await act(async () => {
    renderer = create(React.createElement(PetsPanel, { ...props, navigation }));
  });
  const button = (label: string) =>
    renderer!.root
      .findAllByType("Pressable" as never)
      .find((node) => node.props.accessibilityLabel === label)!;
  try {
    const path = renderer!.root
      .findAllByType("TextInput" as never)
      .find((node) => node.props.accessibilityLabel === "daemon 宠物 ZIP 绝对路径")!;
    await act(async () => path.props.onChangeText("/tmp/cat.zip"));
    await act(async () => button("导入宠物 ZIP").props.onPress());
    expect(pets).toHaveBeenCalledTimes(1);
    await act(async () => button("确认执行").props.onPress());
    expect(pets).toHaveBeenCalledWith({
      action: "import",
      filePath: "/tmp/cat.zip",
      confirmed: true,
    });
    await act(async () => {
      button("与伙伴 Milo 对话").props.onPressIn();
      button("与伙伴 Milo 对话").props.onPress();
    });
    expect(openAgent).toHaveBeenCalledWith({ agentId: "main", serverId: "native" });
    expect(renderer!.root.findAllByType("Image" as never)).toHaveLength(0);
  } finally {
    await act(async () => renderer!.unmount());
  }
});
test("native drag stays within measured page and never turns a drag into a chat click", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setup();
  let renderer: ReactTestRenderer;
  const openAgent = vi.fn(),
    navigation = { openAgent, openWorkspace: vi.fn() };
  await act(async () => {
    renderer = create(React.createElement(CompanionPetOverlay, { ...props, navigation }));
  });
  try {
    const container = renderer!.root
      .findAllByType("View" as never)
      .find((node) => node.props.onLayout)!;
    expect(container).toBeTruthy();
    await act(async () =>
      container.props.onLayout({ nativeEvent: { layout: { width: 180, height: 190 } } }),
    );
    const movable = () =>
      renderer!.root.findAllByType("View" as never).find((node) => node.props.handlers)!;
    const sprite = renderer!.root.findAllByType("Pressable" as never)[0];
    await act(async () => sprite.props.onPressIn());
    await act(async () => movable().props.handlers.onPanResponderGrant());
    await act(async () => movable().props.handlers.onPanResponderMove({}, { dx: -999, dy: -999 }));
    expect(movable().props.style.right).toBeLessThanOrEqual(76);
    expect(movable().props.style.bottom).toBeLessThanOrEqual(86);
    await act(async () => {
      movable().props.handlers.onPanResponderRelease();
      sprite.props.onPress();
    });
    expect(openAgent).not.toHaveBeenCalled();
  } finally {
    await act(async () => renderer!.unmount());
  }
});
test("contribution uses only real screen/sidebar APIs and cleans up registrations", () => {
  const order: string[] = [];
  const addScreen = vi.fn(() => () => {
      order.push("screen");
    }),
    addSidebarFooterItem = vi.fn(() => () => {
      order.push("sidebar");
    });
  const cleanup = contributePets({
    addScreen,
    addSidebarFooterItem,
  } as unknown as PluginClientContext);
  expect(addScreen).toHaveBeenCalledWith(
    expect.objectContaining({ id: "companion-pets", Component: PetsPanel }),
  );
  expect(addSidebarFooterItem).toHaveBeenCalledWith(
    expect.objectContaining({ id: "companion-pets" }),
  );
  cleanup();
  expect(order).toEqual(["sidebar", "screen"]);
});
