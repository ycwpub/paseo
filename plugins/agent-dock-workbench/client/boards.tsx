import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from "react";
import {
  View,
  Text,
  TextInput,
  Pressable,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useRpc, useSubscription, type PluginScreenProps } from "@getpaseo/plugin/client";
import {
  boardsList,
  boardsGet,
  boardsCreate,
  boardsMutate,
  boardsImport,
  boardsExport,
  boardsAsk,
  boardsWatch,
  type HydratedBoard,
  type BoardMutation,
  boardTemplate,
  columnSpec,
} from "../shared/boards.js";
import type { z } from "zod";
import { TextAssistField, type TextAssistOptions } from "./text-assist.js";

type LocalMutation = BoardMutation extends infer M
  ? M extends { boardId: string }
    ? Omit<M, "boardId" | "actor" | "expectedRevision" | "clientMutationId">
    : never
  : never;

function BoardButton({
  label,
  onPress,
  disabled,
  box,
  color,
}: {
  label: string;
  onPress: () => void;
  disabled: boolean;
  box: StyleProp<ViewStyle>;
  color: StyleProp<TextStyle>;
}) {
  const action = useRef(onPress);
  action.current = onPress;
  const press = useCallback(() => action.current(), []);
  return (
    <Pressable accessibilityRole="button" disabled={disabled} style={box} onPress={press}>
      <Text style={color}>{label}</Text>
    </Pressable>
  );
}

type DragKind = "column" | "item";
interface DragTarget {
  kind: DragKind;
  id: string;
  columnId: string;
}
interface BoardDrag extends DragTarget {
  boardId: string;
  revision: number;
  token: string;
  itemIds: string[];
}
interface BoardDragController {
  web: boolean;
  busy: boolean;
  start: (target: DragTarget, transfer: DataTransfer) => boolean;
  accepts: (target: DragTarget) => boolean;
  drop: (target: DragTarget, transfer: DataTransfer) => void;
  end: () => void;
}
const dragMime = "application/x-paseo-board-drag";
const dragZoneStyle = { display: "flex", flexDirection: "column" } as const;
const DragContext = createContext<BoardDragController | null>(null);

function dragMutation(
  board: HydratedBoard,
  drag: BoardDrag,
  target: DragTarget,
): LocalMutation | null {
  if (!board.columns.some((column) => column.id === target.columnId)) return null;
  if (drag.kind === "column") {
    if (target.kind !== "column" || target.id === drag.id) return null;
    const from = board.columns.findIndex((column) => column.id === drag.id);
    const to = board.columns.findIndex((column) => column.id === target.id);
    if (from < 0 || to < 0) return null;
    const beforeColumnId = from < to ? board.columns[to + 1]?.id : target.id;
    return { op: "column.move", columnId: drag.id, beforeColumnId };
  }
  const items = board.columns.flatMap((column) => column.items);
  if (!drag.itemIds.every((id) => items.some((item) => item.id === id))) return null;
  if (
    target.kind === "item" &&
    !items.some((item) => item.id === target.id && item.columnId === target.columnId)
  )
    return null;
  if (target.kind === "item" && drag.itemIds.includes(target.id)) return null;
  return {
    op: "item.move",
    itemIds: drag.itemIds,
    toColumnId: target.columnId,
    beforeItemId: target.kind === "item" ? target.id : undefined,
    applyAction: false,
  };
}

function useBoardDrag(
  board: HydratedBoard | null,
  web: boolean,
  busy: boolean,
  selected: string[],
  change: (input: LocalMutation) => void,
): BoardDragController {
  const drag = useRef<BoardDrag | null>(null);
  const end = useCallback(() => {
    drag.current = null;
  }, []);
  const start = useCallback(
    (target: DragTarget, transfer: DataTransfer) => {
      if (!board || busy || board.board.archivedAt) return false;
      const items = board.columns.flatMap((column) => column.items);
      const itemIds = selected.includes(target.id)
        ? items.filter((item) => selected.includes(item.id)).map((item) => item.id)
        : [target.id];
      const token = `${Date.now()}:${Math.random()}`;
      drag.current = {
        ...target,
        itemIds,
        boardId: board.board.id,
        revision: board.board.revision,
        token,
      };
      transfer.setData(dragMime, token);
      transfer.effectAllowed = "move";
      return true;
    },
    [board, busy, selected],
  );
  const accepts = useCallback(
    (target: DragTarget) => {
      const current = drag.current;
      if (!board || !current || busy || board.board.archivedAt) return false;
      if (board.board.id !== current.boardId || board.board.revision !== current.revision)
        return false;
      return dragMutation(board, current, target) !== null;
    },
    [board, busy],
  );
  const drop = useCallback(
    (target: DragTarget, transfer: DataTransfer) => {
      const current = drag.current;
      const accepted = accepts(target);
      end();
      if (!board || !current || !accepted || transfer.getData(dragMime) !== current.token) return;
      const mutation = dragMutation(board, current, target);
      if (mutation) change(mutation);
    },
    [accepts, board, change, end],
  );
  return useMemo(
    () => ({ web, busy, start, accepts, drop, end }),
    [web, busy, start, accepts, drop, end],
  );
}

function BoardDragZone({
  kind,
  id,
  columnId,
  children,
  style,
}: DragTarget & { children: ReactNode; style: StyleProp<ViewStyle> }) {
  const drag = useContext(DragContext);
  const target = useMemo(() => ({ kind, id, columnId }), [kind, id, columnId]);
  const start = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.stopPropagation();
      if (event.target instanceof Element && event.target.closest("button,input,textarea")) {
        event.preventDefault();
        return;
      }
      if (!drag?.start(target, event.dataTransfer)) event.preventDefault();
    },
    [drag, target],
  );
  const over = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!drag?.accepts(target)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
    },
    [drag, target],
  );
  const drop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (kind === "item" && !drag?.accepts(target)) return;
      event.preventDefault();
      event.stopPropagation();
      drag?.drop(target, event.dataTransfer);
    },
    [drag, kind, target],
  );
  const end = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.stopPropagation();
      drag?.end();
    },
    [drag],
  );
  const content = <View style={style}>{children}</View>;
  if (!drag?.web) return content;
  return (
    <div
      aria-label={`Drag ${kind} ${id}`}
      draggable={!drag.busy}
      style={dragZoneStyle}
      onDragStart={start}
      onDragOver={over}
      onDrop={drop}
      onDragEnd={end}
    >
      {content}
    </div>
  );
}

function BoardSummary({
  board,
  selected,
  color,
}: {
  board: HydratedBoard | null;
  selected: number;
  color: StyleProp<TextStyle>;
}) {
  if (!board) return null;
  return (
    <Text style={color}>
      共 {board.summary.totalItems} 项 · 运行 {board.summary.running} · 需要你{" "}
      {board.summary.needsAttention} · 验收 {board.summary.review} · 完成 {board.summary.done} ·
      已选 {selected}
    </Text>
  );
}

function BoardViewControls({
  board,
  change,
  button,
  filter,
}: {
  board: HydratedBoard | null;
  change: (mutation: LocalMutation) => void;
  button: (label: string, action: () => void) => ReactNode;
  filter: HydratedBoard["board"]["filter"];
}) {
  if (!board) return null;
  return (
    <>
      {button("保存筛选", () => change({ op: "board.update", patch: { filter } }))}
      {button(board.board.viewMode === "lanes" ? "网格视图" : "泳道视图", () =>
        change({
          op: "board.update",
          patch: { viewMode: board.board.viewMode === "lanes" ? "grid" : "lanes" },
        }),
      )}
      {button(board.board.density === "compact" ? "宽松密度" : "紧凑密度", () =>
        change({
          op: "board.update",
          patch: { density: board.board.density === "compact" ? "comfortable" : "compact" },
        }),
      )}
    </>
  );
}

function placementLabel(item: HydratedBoard["columns"][number]["items"][number]) {
  if (item.manualOverride) return "手动覆盖";
  return item.virtual ? "规则卡片" : "自动规则";
}

export function BoardsPanel({ theme, layout, navigation, host }: PluginScreenProps) {
  const list = useRpc(boardsList),
    get = useRpc(boardsGet),
    create = useRpc(boardsCreate),
    mutate = useRpc(boardsMutate),
    importBoard = useRpc(boardsImport),
    exportBoard = useRpc(boardsExport),
    ask = useRpc(boardsAsk);
  const [boards, setBoards] = useState<Awaited<ReturnType<typeof list>>>([]),
    [board, setBoard] = useState<HydratedBoard | null>(null);
  const [boardId, setBoardId] = useState<string | undefined>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [selected, setSelected] = useState<string[]>([]);
  const [name, setName] = useState("新看板"),
    [template, setTemplate] = useState<"status" | "blank" | "project">("status"),
    [query, setQuery] = useState("");
  const [provider, setProvider] = useState(""),
    [stateFilter, setStateFilter] = useState(""),
    [source, setSource] = useState(""),
    [cwd, setCwd] = useState(""),
    [agentFilter, setAgentFilter] = useState("");
  const [pinned, setPinned] = useState(false),
    [closed, setClosed] = useState(true),
    [includeArchived, setIncludeArchived] = useState(false);
  const [column, setColumn] = useState('{"name":"新列","rule":null}'),
    [columnId, setColumnId] = useState<string | null>(null);
  const [entityKind, setEntityKind] = useState<"note" | "task" | "session">("note"),
    [entityId, setEntityId] = useState(""),
    [title, setTitle] = useState(""),
    [note, setNote] = useState(""),
    [tags, setTags] = useState("");
  const [transfer, setTransfer] = useState(""),
    [agentId, setAgentId] = useState(""),
    [prompt, setPrompt] = useState(""),
    [confirm, setConfirm] = useState("");
  const [description, setDescription] = useState("");
  const editingBoard = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!board || editingBoard.current === board.board.id) return;
    editingBoard.current = board.board.id;
    setName(board.board.name);
    setDescription(board.board.description);
  }, [board]);
  const toggleSelected = useCallback((itemId: string) => {
    setSelected((values) =>
      values.includes(itemId) ? values.filter((id) => id !== itemId) : [...values, itemId],
    );
  }, []);
  const filter = useMemo(
    () => ({
      query,
      provider,
      state: stateFilter,
      source,
      cwd,
      agentId: agentFilter,
      onlyPinned: pinned,
      showClosed: closed,
    }),
    [query, provider, stateFilter, source, cwd, agentFilter, pinned, closed],
  );
  const refresh = useCallback(async () => {
    const values = await list({ includeArchived });
    setBoards(values);
    const value = await get({ boardId, filter });
    setBoard(value);
  }, [list, get, includeArchived, boardId, filter]);
  const watch = useSubscription(boardsWatch, { boardId, afterSeq: 0 }, (value) => {
    if (value.board && (!boardId || value.board.board.id === boardId))
      void get({ boardId, filter })
        .then(setBoard)
        .catch((e) => setError(String(e)));
  });
  useEffect(() => {
    let live = true;
    void list({ includeArchived }).then((values) => {
      if (live) setBoards(values);
      return undefined;
    });
    void get({ boardId, filter })
      .then((value) => {
        if (live) setBoard(value);
        return undefined;
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [list, get, boardId, includeArchived, filter]);
  const busyRef = useRef(false);
  const run = useCallback(
    (work: () => Promise<unknown>) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      setError("");
      void work()
        .then(refresh)
        .catch((e) => setError(e instanceof Error ? e.message : String(e)))
        .finally(() => {
          busyRef.current = false;
          setBusy(false);
        });
    },
    [refresh],
  );
  const change = useCallback(
    (input: LocalMutation) => {
      if (!board) return;
      run(async () => {
        const result = await mutate({
          ...input,
          boardId: board.board.id,
          expectedRevision: board.board.revision,
          actor: "web",
          clientMutationId: `${Date.now()}:${Math.random()}`,
        } as BoardMutation);
        if (result.warnings.length) setError(result.warnings.join("\n"));
        if (!result.board) setBoardId(undefined);
        setSelected([]);
      });
    },
    [board, mutate, run],
  );
  const drag = useBoardDrag(board, layout.platform === "web", busy, selected, change);
  const box = useMemo(
    () => ({
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: 8,
      padding: 10,
    }),
    [theme.colors.border],
  );
  const color = useMemo(() => ({ color: theme.colors.foreground }), [theme.colors.foreground]);
  const styles = useMemo(
    () =>
      ({
        field: { ...box, ...color, minHeight: 40 },
        multilineField: { ...box, ...color, minHeight: 100 },
        container: { padding: layout.compact ? 12 : 20, gap: 14 },
        heading: { ...color, fontSize: 24 },
        muted: { color: theme.colors.foregroundMuted },
        danger: { color: theme.colors.statusDanger },
        gap8: { gap: 8 },
        actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
        subheading: { ...color, fontSize: 18 },
        filters: { flexDirection: layout.compact ? "column" : "row", gap: 8 },
        wrappedActions: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
        columns: {
          flexDirection: board?.board.viewMode === "grid" ? "column" : "row",
          gap: 12,
        },
        column: { ...box, width: layout.compact ? 280 : 330, gap: 10 },
        compactActions: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
        gap6: { gap: 6 },
        item: {
          ...box,
          gap: board?.board.density === "compact" ? 5 : 12,
        },
        row: { flexDirection: "row", gap: 8 },
      }) as const,
    [
      box,
      color,
      theme.colors.foregroundMuted,
      theme.colors.statusDanger,
      layout.compact,
      board?.board.viewMode,
      board?.board.density,
    ],
  );
  const button = useCallback(
    (label: string, onPress: () => void) => (
      <BoardButton label={label} onPress={onPress} disabled={busy} box={box} color={color} />
    ),
    [busy, box, color],
  );
  const assistContext = useCallback(
    () => ({
      purpose: "Task board",
      boardName: board?.board.name ?? name,
      sessionTitle: title,
      cwd,
      cards: board?.columns.flatMap((col) =>
        col.items.filter((item) => selected.includes(item.id)).map((item) => item.live.title),
      ),
    }),
    [board, name, title, cwd, selected],
  );
  const field = (
    label: string,
    value: string,
    setter: (value: string) => void,
    multiline = false,
    mode?: TextAssistOptions["mode"],
  ) =>
    mode ? (
      <TextAssistField
        label={label}
        colors={theme.colors}
        mode={mode}
        value={value}
        onChangeText={setter}
        resetKey={`${host.id}:${board?.board.id ?? "new"}:${label}`}
        context={assistContext}
        editable={!busy}
        multiline={multiline}
        placeholder={label}
        placeholderTextColor={theme.colors.foregroundMuted}
        style={multiline ? styles.multilineField : styles.field}
      />
    ) : (
      <TextInput
        accessibilityLabel={label}
        placeholder={label}
        placeholderTextColor={theme.colors.foregroundMuted}
        value={value}
        onChangeText={setter}
        multiline={multiline}
        style={multiline ? styles.multilineField : styles.field}
      />
    );
  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.heading}>任务看板</Text>
      <Text style={styles.muted}>
        多看板 · 自动规则与手动覆盖 · 实时 {watch.status} · 修改带版本校验
      </Text>
      {error ? (
        <Text accessibilityRole="alert" style={styles.danger}>
          {error}
        </Text>
      ) : null}
      <ScrollView horizontal contentContainerStyle={styles.gap8}>
        {boards.map((value) => (
          <View key={value.id}>
            {button(
              `${value.isDefault ? "默认 · " : ""}${value.name}${
                value.archivedAt ? "（已归档）" : ""
              }`,
              () => {
                setBoardId(value.id);
                setSelected([]);
              },
            )}
          </View>
        ))}
      </ScrollView>
      <View style={styles.actions}>
        {button("刷新", () => run(async () => {}))}
        {button(includeArchived ? "隐藏归档看板" : "显示归档看板", () =>
          setIncludeArchived(!includeArchived),
        )}
        {board && button("设为默认", () => change({ op: "board.select" }))}
        {board &&
          button(board.board.archivedAt ? "恢复看板" : "归档看板", () =>
            change({ op: "board.archive", archived: !board.board.archivedAt }),
          )}
        {board &&
          button(confirm === "delete" ? "确认删除看板" : "删除看板", () => {
            if (confirm === "delete") {
              change({ op: "board.delete" });
              setConfirm("");
            } else setConfirm("delete");
          })}
      </View>
      {field("看板名称", name, setName, false, "title_generate")}
      {field("看板说明", description, setDescription, true, "description_polish")}
      <View style={styles.actions}>
        {(["status", "blank", "project"] as const).map((value) => (
          <View key={value}>
            {button(
              `${template === value ? "已选 · " : ""}${
                { status: "运行状态", blank: "空白", project: "项目" }[value]
              }`,
              () => setTemplate(value),
            )}
          </View>
        ))}
        {button("新建看板", () =>
          run(async () => {
            const value = await create({
              name,
              description,
              template,
              cwds: cwd ? cwd.split(",") : [],
            });
            setBoardId(value.board.id);
          }),
        )}
        {board &&
          button("重命名", () => change({ op: "board.update", patch: { name, description } }))}
      </View>
      <Text style={styles.subheading}>筛选</Text>
      {field("搜索标题、笔记与标签", query, setQuery)}
      <View style={styles.filters}>
        {field("Provider", provider, setProvider)}
        {field("状态", stateFilter, setStateFilter)}
        {field("来源", source, setSource)}
        {field("工作目录", cwd, setCwd)}
        {field("所属 Agent ID", agentFilter, setAgentFilter)}
      </View>
      <View style={styles.wrappedActions}>
        {button(pinned ? "显示全部卡片" : "只看置顶", () => setPinned(!pinned))}
        {button(closed ? "隐藏已完成" : "显示已完成", () => setClosed(!closed))}
        <BoardViewControls board={board} change={change} button={button} filter={filter} />
      </View>
      <BoardSummary board={board} selected={selected.length} color={color} />
      <DragContext.Provider value={drag}>
        <ScrollView
          horizontal={board?.board.viewMode !== "grid"}
          contentContainerStyle={styles.columns}
        >
          {board?.columns.map((col, colIndex) => (
            <BoardDragZone
              key={col.id}
              kind="column"
              id={col.id}
              columnId={col.id}
              style={styles.column}
            >
              <Text style={styles.subheading}>
                {col.name} · {col.items.length}
                {col.wipLimit ? ` / WIP ${col.wipLimit}` : ""}
              </Text>
              <View style={styles.compactActions}>
                {button(col.collapsed ? "展开" : "折叠", () =>
                  change({
                    op: "column.update",
                    columnId: col.id,
                    patch: { collapsed: !col.collapsed },
                  }),
                )}
                {button("编辑列及规则", () => {
                  const {
                    items: _items,
                    id: _id,
                    boardId: _board,
                    position: _pos,
                    createdAt: _created,
                    updatedAt: _updated,
                    ...spec
                  } = col;
                  setColumn(JSON.stringify(spec, null, 2));
                  setColumnId(col.id);
                })}
                {colIndex > 0 &&
                  button("前移", () =>
                    change({
                      op: "column.move",
                      columnId: col.id,
                      beforeColumnId: board.columns[colIndex - 1]!.id,
                    }),
                  )}
                {button("删除列", () => {
                  if (confirm === col.id) {
                    change({
                      op: "column.delete",
                      columnId: col.id,
                      moveToColumnId: board.columns.find((other) => other.id !== col.id)?.id,
                    });
                    setConfirm("");
                  } else {
                    setConfirm(col.id);
                    setError("再次点击删除列；现有卡片将移至相邻列。");
                  }
                })}
              </View>
              {selected.length > 0 && (
                <View style={styles.gap6}>
                  {button("将所选卡片移到此列", () =>
                    change({
                      op: "item.move",
                      itemIds: selected,
                      toColumnId: col.id,
                    }),
                  )}
                  {col.onDropAction !== "none" &&
                    button("移动并确认落列动作", () =>
                      change({
                        op: "item.move",
                        itemIds: selected,
                        toColumnId: col.id,
                        applyAction: true,
                      }),
                    )}
                </View>
              )}
              {!col.collapsed &&
                col.items.map((item, index) => (
                  <BoardDragZone
                    key={item.id}
                    kind="item"
                    id={item.id}
                    columnId={col.id}
                    style={styles.item}
                  >
                    {button(
                      `${selected.includes(item.id) ? "已选 · " : ""}${item.live.title}`,
                      () => toggleSelected(item.id),
                    )}
                    <Text style={color}>
                      {item.entityKind} · {item.live.visualState} · {item.live.provider} ·{" "}
                      {item.live.model}
                    </Text>
                    <Text selectable style={styles.muted}>
                      {item.live.cwd} · {item.live.source} · {placementLabel(item)}
                    </Text>
                    {item.userNote && <Text style={color}>{item.userNote}</Text>}
                    {item.kittenNote && <Text style={color}>Agent 备注：{item.kittenNote}</Text>}
                    <Text style={color}>{item.tags.join(" · ")}</Text>
                    <View style={styles.compactActions}>
                      {button(item.pinned ? "取消置顶" : "置顶", () =>
                        change({
                          op: "item.update",
                          itemId: item.id,
                          patch: { pinned: !item.pinned },
                        }),
                      )}
                      {button("更新笔记与标签", () =>
                        change({
                          op: "item.update",
                          itemId: item.id,
                          patch: {
                            userNote: note,
                            tags: tags.split(",").filter(Boolean),
                          },
                        }),
                      )}
                      {item.manualOverride &&
                        button("恢复自动规则", () =>
                          change({
                            op: "item.update",
                            itemId: item.id,
                            patch: { manualOverride: false },
                          }),
                        )}
                      {index > 0 &&
                        button("上移", () =>
                          change({
                            op: "item.move",
                            itemIds: [item.id],
                            toColumnId: col.id,
                            beforeItemId: col.items[index - 1]!.id,
                          }),
                        )}
                      {item.live.sessionId &&
                        navigation &&
                        button("打开会话", () =>
                          navigation.openAgent({
                            agentId: item.live.sessionId!,
                            serverId: host.id,
                          }),
                        )}
                      {!item.virtual &&
                        button("移除卡片", () => change({ op: "item.remove", itemIds: [item.id] }))}
                    </View>
                  </BoardDragZone>
                ))}
              {button("添加卡片到此列", () =>
                change({
                  op: "item.add",
                  columnId: col.id,
                  entityKind,
                  entityId: entityKind === "note" ? undefined : entityId,
                  title,
                  userNote: note,
                  tags: tags.split(",").filter(Boolean),
                }),
              )}
            </BoardDragZone>
          ))}
        </ScrollView>
      </DragContext.Provider>
      <Text style={styles.subheading}>卡片编辑</Text>
      <View style={styles.row}>
        {(["note", "task", "session"] as const).map((value) => (
          <View key={value}>
            {button(
              `${entityKind === value ? "已选 · " : ""}${
                { note: "笔记", task: "任务", session: "会话" }[value]
              }`,
              () => setEntityKind(value),
            )}
          </View>
        ))}
      </View>
      {entityKind !== "note" && field("真实任务或会话 ID", entityId, setEntityId)}
      {field("卡片标题", title, setTitle, false, "title_generate")}
      {field("用户笔记", note, setNote, true, "description_polish")}
      {field("标签（逗号分隔）", tags, setTags)}
      <Text style={styles.subheading}>列配置</Text>
      {field("列名称、规则与落列动作 JSON", column, setColumn, true)}
      {button(columnId ? "保存列配置" : "添加列", () => {
        try {
          const spec = columnSpec.parse(JSON.parse(column));
          change(
            columnId
              ? { op: "column.update", columnId, patch: spec }
              : { op: "column.add", column: spec },
          );
          setColumnId(null);
        } catch (e) {
          setError(String(e));
        }
      })}
      <Text style={styles.subheading}>模板导入与导出</Text>
      {field("看板模板 JSON", transfer, setTransfer, true)}
      <View style={styles.wrappedActions}>
        {board &&
          button("导出含卡片模板", () =>
            run(async () => {
              setTransfer(
                JSON.stringify(
                  await exportBoard({
                    boardId: board.board.id,
                    includeItems: true,
                  }),
                  null,
                  2,
                ),
              );
            }),
          )}
        {button("导入新看板", () =>
          run(async () => {
            const value = await importBoard({
              template: boardTemplate.parse(JSON.parse(transfer)) as z.infer<typeof boardTemplate>,
            });
            setBoardId(value.board.id);
          }),
        )}
      </View>
      <Text style={styles.subheading}>看板 Agent 指令</Text>
      {field("目标 Paseo Agent ID", agentId, setAgentId)}
      {field("指令", prompt, setPrompt, true, "prompt_optimize")}
      {board &&
        button("发送所选卡片上下文", () =>
          run(() => ask({ boardId: board.board.id, agentId, prompt, itemIds: selected })),
        )}
    </ScrollView>
  );
}
