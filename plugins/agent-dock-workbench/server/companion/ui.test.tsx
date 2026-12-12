import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, test, vi } from "vitest";
import { CompanionPanel } from "../../client/companion.js";
import { defaultLifecycleConfig } from "../../shared/companion.js";
import type { PluginScreenProps } from "@getpaseo/plugin/client";

const mocks = vi.hoisted(() => ({
  command: vi.fn(),
  snapshot: vi.fn(),
  pets: vi.fn(),
  asset: vi.fn(),
}));
vi.mock("react-native", () => ({
  View: "View",
  Text: "Text",
  TextInput: "TextInput",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  Image: "Image",
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) =>
    ({
      "companion.snapshot": mocks.snapshot,
      "companion.command": mocks.command,
      "companion.pets": mocks.pets,
      "companion.pet_asset": mocks.asset,
    })[contract.name],
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  AgentChat: (props: { agentId: string }) => React.createElement("NativeAgentChat", props),
}));

test("Chinese panel requires a visible confirmation before native permission response", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const state = {
    version: 1,
    revision: 0,
    mainAgentId: "main",
    companions: [
      {
        id: "main-companion",
        agentId: "main",
        name: "助手",
        state: "active",
        lifeStage: "young",
        generation: 1,
      },
    ],
    tasks: [],
    watches: [],
    drafts: [],
    sideChats: [],
    handoffs: [],
    maintenance: [],
    archiveBatches: [],
    signals: [],
    reviews: [],
    permissions: [{ agentId: "main", requestId: "perm", title: "命令审批" }],
    routing: { profiles: [] },
    lifecycle: defaultLifecycleConfig,
  };
  mocks.snapshot.mockResolvedValue(state);
  mocks.command.mockResolvedValue(state);
  mocks.pets.mockResolvedValue({ selectedId: "builtin", pets: [] });
  let renderer: ReactTestRenderer;
  const props = {
    theme: {
      colors: {
        surface0: "#fff",
        foreground: "#000",
        foregroundMuted: "#666",
        border: "#ccc",
        statusDanger: "#a00",
      },
    },
    layout: { compact: false },
    params: {},
  } as unknown as PluginScreenProps;
  await act(async () => {
    renderer = create(<CompanionPanel {...props} />);
  });
  try {
    const buttons = () => renderer!.root.findAllByType("Pressable" as never);
    const find = (label: string) =>
      buttons().find((node) => node.props.accessibilityLabel === label)!;
    await act(async () => {
      find("允许权限 perm").props.onPress();
    });
    expect(mocks.command).not.toHaveBeenCalled();
    expect(find("确认执行")).toBeTruthy();
    await act(async () => {
      find("确认执行").props.onPress();
    });
    expect(mocks.command).toHaveBeenCalledWith({
      type: "permission.respond",
      agentId: "main",
      requestId: "perm",
      decision: "allow",
      confirmed: true,
    });
  } finally {
    await act(async () => {
      renderer!.unmount();
    });
    vi.unstubAllGlobals();
  }
});

test("pet interaction persists outside scrolling controls and opens the actual native companion chat", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.snapshot.mockResolvedValue({
    version: 1,
    revision: 0,
    mainAgentId: "main",
    companions: [
      {
        id: "companion",
        agentId: "main",
        name: "Main",
        state: "active",
        lifeStage: "young",
        generation: 1,
      },
    ],
    tasks: [],
    watches: [],
    drafts: [],
    sideChats: [],
    handoffs: [],
    maintenance: [],
    archiveBatches: [],
    signals: [],
    reviews: [],
    permissions: [],
    recoveryAudit: [],
    takeovers: [],
    routing: { profiles: [] },
    lifecycle: defaultLifecycleConfig,
  });
  mocks.pets.mockResolvedValue({ selectedId: "builtin", pets: [] });
  const openAgent = vi.fn();
  let renderer: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      <CompanionPanel
        {...({
          theme: {
            colors: {
              surface0: "#fff",
              foreground: "#000",
              foregroundMuted: "#666",
              border: "#ccc",
              statusDanger: "#a00",
            },
          },
          layout: { compact: true },
          params: {},
          navigation: { openAgent },
        } as unknown as PluginScreenProps)}
      />,
    );
  });
  try {
    const pet = renderer!.root
      .findAllByType("Pressable" as never)
      .find((node) => node.props.accessibilityLabel === "与伙伴 Main 对话")!;
    expect(pet).toBeTruthy();
    for (let node = pet.parent; node; node = node.parent) expect(node.type).not.toBe("ScrollView");
    expect(pet.props.accessibilityRole).toBe("button");
    await act(async () => {
      pet.props.onPress();
    });
    expect(renderer!.root.findByType("NativeAgentChat" as never).props.agentId).toBe("main");
    const reload = renderer!.root
      .findAllByType("Pressable" as never)
      .find((node) => node.props.accessibilityLabel === "刷新状态")!;
    await act(async () => {
      reload.props.onPress();
    });
    expect(renderer!.root.findByType("NativeAgentChat" as never).props.agentId).toBe("main");
    expect(openAgent).not.toHaveBeenCalled();
  } finally {
    await act(async () => {
      renderer!.unmount();
    });
    vi.unstubAllGlobals();
  }
});
