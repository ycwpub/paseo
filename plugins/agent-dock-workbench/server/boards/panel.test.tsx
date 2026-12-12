// @vitest-environment jsdom
import { createElement, type ChangeEvent, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { BoardsPanel } from "../../client/boards.js";
import { hydratedBoard } from "../../shared/boards.js";

const transport = vi.hoisted(() => ({ methods: new Map<string, ReturnType<typeof vi.fn>>() }));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => transport.methods.get(contract.name),
  useSubscription: () => ({ status: "live" }),
}));
interface NativeProps {
  children?: ReactNode;
  accessibilityRole?: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  onPress?: () => void;
  value?: string;
  onChangeText?: (value: string) => void;
}
vi.mock("react-native", () => ({
  View: ({ children }: NativeProps) => createElement("div", {}, children),
  Text: ({ children }: NativeProps) => createElement("span", {}, children),
  Pressable: ({ children, onPress, disabled }: NativeProps) =>
    createElement("button", { type: "button", onClick: onPress, disabled }, children),
  TextInput: ({ value, onChangeText, accessibilityLabel }: NativeProps) =>
    createElement("textarea", {
      value,
      "aria-label": accessibilityLabel,
      onChange: (event: ChangeEvent<HTMLTextAreaElement>) => onChangeText?.(event.target.value),
    }),
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  ScrollView: ({ children }: NativeProps) => createElement("div", {}, children),
}));
const props: PluginScreenProps = {
  host: { id: "isolated", label: "Isolated" },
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
  layout: { compact: false, platform: "web" },
  params: {},
  openScreen: vi.fn(),
};
function fixture() {
  const at = new Date().toISOString();
  return hydratedBoard.parse({
    board: {
      id: "board",
      name: "Board",
      description: "",
      isDefault: true,
      viewMode: "lanes",
      density: "compact",
      filter: {},
      revision: 7,
      createdAt: at,
      updatedAt: at,
    },
    columns: ["left", "right"].map((id, index) => ({
      id,
      boardId: "board",
      name: id,
      position: index,
      createdAt: at,
      updatedAt: at,
      onDropAction: "archive_session",
      items:
        index === 0
          ? ["one", "two"].map((itemId, position) => ({
              id: itemId,
              boardId: "board",
              columnId: id,
              entityKind: "note",
              entityId: itemId,
              position,
              pinned: false,
              manualOverride: true,
              tags: [],
              addedBy: "web",
              createdAt: at,
              updatedAt: at,
              live: { entityKind: "note", entityId: itemId, title: itemId, updatedAt: at },
            }))
          : [],
    })),
    summary: { totalItems: 2, running: 0, needsAttention: 0, review: 0, done: 0 },
  });
}
function setup() {
  const board = fixture();
  const get = vi.fn().mockResolvedValue(board);
  const mutate = vi.fn().mockResolvedValue({ board, warnings: [] });
  transport.methods.set("boards.list", vi.fn().mockResolvedValue([board.board]));
  transport.methods.set("boards.get", get);
  transport.methods.set("boards.mutate", mutate);
  return { board, get, mutate, view: render(createElement(BoardsPanel, props)) };
}
function transfer() {
  const values = new Map<string, string>();
  return {
    effectAllowed: "none",
    dropEffect: "none",
    setData: (key: string, value: string) => values.set(key, value),
    getData: (key: string) => values.get(key) ?? "",
  };
}
async function zone(kind: string, id: string) {
  return screen.findByLabelText(`Drag ${kind} ${id}`);
}
afterEach(() => {
  cleanup();
  transport.methods.clear();
});
test("web card drop sends a versioned move across columns without executing drop actions", async () => {
  const { mutate } = setup();
  const dataTransfer = transfer();
  fireEvent.dragStart(await zone("item", "one"), { dataTransfer });
  fireEvent.dragOver(await zone("column", "right"), { dataTransfer });
  fireEvent.drop(await zone("column", "right"), { dataTransfer });
  await waitFor(() =>
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        op: "item.move",
        boardId: "board",
        expectedRevision: 7,
        itemIds: ["one"],
        toColumnId: "right",
        applyAction: false,
      }),
    ),
  );
});
test("web card drop reorders within a column and preserves board order for multiselect", async () => {
  const { mutate } = setup();
  const dataTransfer = transfer();
  fireEvent.dragStart(await zone("item", "two"), { dataTransfer });
  fireEvent.drop(await zone("item", "one"), { dataTransfer });
  await waitFor(() =>
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({ itemIds: ["two"], toColumnId: "left", beforeItemId: "one" }),
    ),
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "two" }).hasAttribute("disabled")).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "two" }));
  fireEvent.click(screen.getByRole("button", { name: "one" }));
  fireEvent.dragStart(await zone("item", "two"), { dataTransfer });
  fireEvent.drop(await zone("column", "right"), { dataTransfer });
  await waitFor(() =>
    expect(mutate).toHaveBeenLastCalledWith(
      expect.objectContaining({ itemIds: ["one", "two"], toColumnId: "right" }),
    ),
  );
});
test("web columns can be reordered", async () => {
  const { mutate } = setup();
  const dataTransfer = transfer();
  fireEvent.dragStart(await zone("column", "right"), { dataTransfer });
  fireEvent.drop(await zone("column", "left"), { dataTransfer });
  await waitFor(() =>
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({ op: "column.move", columnId: "right", beforeColumnId: "left" }),
    ),
  );
});
test("forward column drag moves after its target rather than back before it", async () => {
  const { mutate } = setup();
  const dataTransfer = transfer();
  fireEvent.dragStart(await zone("column", "left"), { dataTransfer });
  fireEvent.drop(await zone("column", "right"), { dataTransfer });
  await waitFor(() =>
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({ op: "column.move", columnId: "left", beforeColumnId: undefined }),
    ),
  );
});
test("untrusted and canceled drags never mutate", async () => {
  const { mutate } = setup();
  const dataTransfer = transfer();
  const item = await zone("item", "one"),
    target = await zone("column", "right");
  fireEvent.drop(target, { dataTransfer });
  fireEvent.dragStart(item, { dataTransfer });
  fireEvent.drop(target, { dataTransfer: transfer() });
  fireEvent.dragEnd(item, { dataTransfer });
  fireEvent.drop(target, { dataTransfer });
  expect(mutate).not.toHaveBeenCalled();
});
test("stale revision drops are rejected after refresh", async () => {
  const { get, board, mutate } = setup();
  const dataTransfer = transfer();
  fireEvent.dragStart(await zone("item", "one"), { dataTransfer });
  get.mockResolvedValue({ ...board, board: { ...board.board, revision: 8 } });
  fireEvent.click(screen.getByRole("button", { name: "刷新" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "刷新" }).hasAttribute("disabled")).toBe(false),
  );
  fireEvent.drop(await zone("column", "right"), { dataTransfer });
  expect(mutate).not.toHaveBeenCalled();
});
test("busy board blocks another drag and duplicate drops", async () => {
  const { mutate } = setup();
  let finish: (() => void) | undefined;
  mutate.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const dataTransfer = transfer();
  fireEvent.dragStart(await zone("item", "one"), { dataTransfer });
  fireEvent.drop(await zone("column", "right"), { dataTransfer });
  fireEvent.dragStart(await zone("item", "two"), { dataTransfer });
  fireEvent.drop(await zone("column", "right"), { dataTransfer });
  expect(mutate).toHaveBeenCalledTimes(1);
  finish?.();
});
test("native board retains accessible button moves without DOM drag wrappers", async () => {
  const { view } = setup();
  view.rerender(
    createElement(BoardsPanel, { ...props, layout: { ...props.layout, platform: "ios" } }),
  );
  await screen.findByRole("button", { name: "one" });
  expect(screen.queryByLabelText("Drag item one")).toBeNull();
  expect(screen.getByRole("button", { name: "上移" })).toBeTruthy();
});
