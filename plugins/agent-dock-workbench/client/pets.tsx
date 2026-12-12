import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Image,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type LayoutChangeEvent,
} from "react-native";
import {
  useRpc,
  type PluginClientContext,
  type PluginScreenProps,
  type PluginSidebarItemProps,
  type PluginSurfaceProps,
} from "@getpaseo/plugin/client";
import { AgentChat, SidebarRow } from "@getpaseo/plugin/client/ui";
import type { z } from "zod";
import {
  companionSnapshotRpc,
  petsRpc,
  petAssetRpc,
  type CompanionState,
  type petSchema,
  type petsStateSchema,
} from "../shared/companion.js";
import {
  petCatalogRpc,
  petDownloadRpc,
  petPreviewRpc,
  petDataUri,
  type PetCatalogEntry,
} from "../shared/pets.js";
import { WebPetFloat, WebPetImport, usePetReducedMotion } from "./web.js";

const builtinRoot = {
  width: 64,
  height: 64,
  alignItems: "center" as const,
  justifyContent: "center" as const,
};
const earsRow = { flexDirection: "row" as const, gap: 24 };
const previewStyle = { width: 100, height: 100 };
const gapStyle = { gap: 8 };
const catalogRowStyle = { gap: 6 };
const chatStyle = { minHeight: 320 };
const nativeOverlayStyle = { position: "absolute" as const, top: 0, left: 0, bottom: 0, right: 0 };
function nativePoint(point: { x: number; y: number }, bounds: { width: number; height: number }) {
  return {
    x: Math.max(-Math.max(0, bounds.width - 128), Math.min(0, point.x)),
    y: Math.max(-Math.max(0, bounds.height - 128), Math.min(0, point.y)),
  };
}

type Pet = z.infer<typeof petSchema>;
type Pets = z.infer<typeof petsStateSchema>;
const emptyPets: Pets = { pets: [], selectedId: "builtin" };
export function petMood(state: CompanionState | null): { row: number; speech: string } {
  if (state?.tasks.some((task) => task.state === "needs_user"))
    return { row: 6, speech: "等待你的决定。点击伙伴继续对话。" };
  if (state?.tasks.some((task) => task.state === "running"))
    return { row: 7, speech: "正在替你执行任务。" };
  if (state?.tasks.some((task) => task.state === "review"))
    return { row: 8, speech: "任务已完成，等待验收。" };
  if (state?.tasks.some((task) => task.state === "accepted"))
    return { row: 4, speech: "任务已通过验收！" };
  return {
    row: 0,
    speech: state?.mainAgentId ? "我在这里。点击伙伴继续对话。" : "先在主会话与督办中认领伙伴。",
  };
}
function usePets() {
  const command = useRpc(petsRpc),
    snapshot = useRpc(companionSnapshotRpc);
  const [pets, setPets] = useState<Pets>(emptyPets),
    [state, setState] = useState<CompanionState | null>(null),
    [error, setError] = useState("");
  const live = useRef(false),
    busy = useRef(false),
    refreshing = useRef(false),
    epoch = useRef(0);
  const [pending, setPending] = useState(false);
  const invalidate = useCallback(() => {
    epoch.current++;
  }, []);
  const refresh = useCallback(async () => {
    if (refreshing.current || busy.current) return;
    const token = epoch.current;
    refreshing.current = true;
    try {
      const results = await Promise.allSettled([command({ action: "list" }), snapshot({})]);
      if (!live.current || epoch.current !== token) return;
      if (results[0].status === "fulfilled") setPets(results[0].value);
      if (results[1].status === "fulfilled") setState(results[1].value);
      for (const result of results)
        if (result.status === "rejected") setError(String(result.reason));
    } finally {
      refreshing.current = false;
    }
  }, [command, snapshot]);
  useEffect(() => {
    live.current = true;
    void refresh();
    const timer = setInterval(() => {
      void refresh();
    }, 5000);
    return () => {
      live.current = false;
      invalidate();
      clearInterval(timer);
    };
  }, [refresh, invalidate]);
  const run = async (operation: () => Promise<Pets>) => {
    if (busy.current) return;
    busy.current = true;
    const token = ++epoch.current;
    setPending(true);
    setError("");
    try {
      const next = await operation();
      if (live.current && token === epoch.current) setPets(next);
    } catch (reason) {
      if (live.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      busy.current = false;
      if (live.current) setPending(false);
    }
  };
  return { pets, state, error, setError, pending, refresh, run, command };
}
function usePetAsset(pet: Pet | undefined, kind: "spritesheet" | "preview") {
  const asset = useRpc(petAssetRpc);
  const [image, setImage] = useState<{ key: string; uri?: string }>({ key: "" });
  const key = pet
    ? `${pet.id}:${kind}:${kind === "preview" ? pet.previewVersion : pet.assetVersion}`
    : "";
  const id = pet?.id,
    hasPreview = pet?.previewMime;
  useEffect(() => {
    let live = true;
    if (!id || (kind === "preview" && !hasPreview)) return;
    void asset({ id, kind })
      .then((result) => {
        if (live) setImage({ key, uri: petDataUri(result.dataUri) });
        return undefined;
      })
      .catch(() => {
        if (live) setImage({ key });
      });
    return () => {
      live = false;
    };
  }, [asset, key, id, hasPreview, kind]);
  const fail = useCallback(() => setImage({ key }), [key]);
  return { uri: key === image.key ? image.uri : undefined, fail };
}
function BuiltinPet({ color }: { color: string }) {
  const ear = useMemo(() => ({ width: 12, height: 14, backgroundColor: color }), [color]);
  const face = useMemo(
    () => ({
      width: 56,
      height: 40,
      borderRadius: 8,
      borderWidth: 3,
      borderColor: color,
      alignItems: "center" as const,
      justifyContent: "center" as const,
    }),
    [color],
  );
  const eyes = useMemo(() => ({ color, fontSize: 20 }), [color]);
  return (
    <View accessibilityLabel="内置像素伙伴" style={builtinRoot}>
      <View style={earsRow}>
        <View style={ear} />
        <View style={ear} />
      </View>
      <View style={face}>
        <Text style={eyes}>• ω •</Text>
      </View>
    </View>
  );
}
function PetSprite({ pet, row, color }: { pet?: Pet; row: number; color: string }) {
  const { uri, fail } = usePetAsset(pet, "spritesheet");
  const reduced = usePetReducedMotion(),
    [tick, setTick] = useState(0);
  useEffect(() => {
    setTick(0);
    if (!uri || reduced) return;
    const timer = setInterval(() => setTick((value) => value + 1), 140);
    return () => clearInterval(timer);
  }, [uri, row, reduced]);
  const width = 72,
    height = pet ? Math.min(86, (72 * pet.cellHeight) / pet.cellWidth) : 72,
    frame = pet && !reduced ? tick % pet.frameCounts[row] : 0;
  const crop = useMemo(() => ({ width, height, overflow: "hidden" as const }), [height]);
  const sheet = useMemo(
    () => ({
      position: "absolute" as const,
      width: width * 8,
      height: height * 9,
      left: -frame * width,
      top: -row * height,
    }),
    [frame, height, row],
  );
  const source = useMemo(() => ({ uri }), [uri]);
  if (!pet || !uri) return <BuiltinPet color={color} />;
  return (
    <View style={crop}>
      <Image
        accessibilityLabel={`${pet.name} 精灵`}
        source={source}
        onError={fail}
        resizeMode="stretch"
        style={sheet}
      />
    </View>
  );
}
function PetPreview({ pet }: { pet: Pet }) {
  const { uri, fail } = usePetAsset(pet, "preview");
  const source = useMemo(() => ({ uri }), [uri]);
  return uri ? (
    <Image
      accessibilityLabel={`${pet.name} 预览`}
      source={source}
      onError={fail}
      resizeMode="contain"
      style={previewStyle}
    />
  ) : null;
}
function PetPreviewImport({
  pet,
  disabled,
  onImport,
  onError,
}: {
  pet: Pet;
  disabled: boolean;
  onImport(id: string, base64: string): void;
  onError(message: string): void;
}) {
  const importImage = useCallback((base64: string) => onImport(pet.id, base64), [onImport, pet.id]);
  return (
    <WebPetImport
      label={`导入预览 ${pet.name}`}
      kind="preview"
      disabled={disabled}
      onImport={importImage}
      onError={onError}
    />
  );
}
function NativePetFloat({
  label,
  speech,
  onPress,
  children,
}: {
  label: string;
  speech: string;
  onPress(): void;
  children: ReactNode;
}) {
  const [position, setPosition] = useState({ x: 0, y: 0 }),
    [hover, setHover] = useState(false);
  const start = useRef(position),
    point = useRef(position),
    bounds = useRef({ width: 0, height: 0 }),
    moved = useRef(false);
  const responder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gesture) => Math.hypot(gesture.dx, gesture.dy) >= 6,
        onPanResponderGrant: () => {
          start.current = point.current;
          moved.current = true;
        },
        onPanResponderMove: (_event, gesture) => {
          point.current = nativePoint(
            { x: start.current.x + gesture.dx, y: start.current.y + gesture.dy },
            bounds.current,
          );
          setPosition(point.current);
        },
        onPanResponderRelease: () => {
          moved.current = true;
        },
        onPanResponderTerminate: () => {
          point.current = nativePoint(start.current, bounds.current);
          setPosition(point.current);
          moved.current = true;
        },
      }),
    [],
  );
  const measure = useCallback((event: LayoutChangeEvent) => {
    bounds.current = event.nativeEvent.layout;
    point.current = nativePoint(point.current, bounds.current);
    setPosition(point.current);
  }, []);
  const style = useMemo(
    () => ({
      position: "absolute" as const,
      bottom: 12 - position.y,
      right: 12 - position.x,
      width: 104,
      height: 104,
      alignItems: "center" as const,
    }),
    [position],
  );
  const hoverIn = useCallback(() => setHover(true), []),
    hoverOut = useCallback(() => setHover(false), []);
  const pressIn = useCallback(() => {
      moved.current = false;
    }, []),
    press = useCallback(() => {
      if (!moved.current) onPress();
    }, [onPress]);
  return (
    <View pointerEvents="box-none" onLayout={measure} style={nativeOverlayStyle}>
      <View {...responder.panHandlers} style={style}>
        {hover ? <Text accessibilityRole="text">{speech}</Text> : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint={speech}
          onHoverIn={hoverIn}
          onHoverOut={hoverOut}
          onFocus={hoverIn}
          onBlur={hoverOut}
          onPressIn={pressIn}
          onPress={press}
        >
          {children}
        </Pressable>
      </View>
    </View>
  );
}
function FloatingPet({
  model,
  theme,
  onPress,
  host,
}: {
  model: ReturnType<typeof usePets>;
  theme: PluginSurfaceProps["theme"];
  host: PluginSurfaceProps["host"];
  onPress(): void;
}) {
  const { row, speech } = petMood(model.state);
  const companion = model.state?.companions.find(
    (item) => item.agentId === model.state?.mainAgentId,
  );
  const label = `与伙伴 ${companion?.name ?? "助手"} 对话`;
  const pet = model.pets.pets.find((item) => item.id === model.pets.selectedId);
  const sprite = <PetSprite pet={pet} row={row} color={theme.colors.foreground} />;
  return Platform.OS === "web" ? (
    <WebPetFloat
      hostId={host.id}
      label={label}
      bubble={speech}
      onPress={onPress}
      foreground={theme.colors.foreground}
      background={theme.colors.surface1}
    >
      {sprite}
    </WebPetFloat>
  ) : (
    <NativePetFloat label={label} speech={speech} onPress={onPress}>
      {sprite}
    </NativePetFloat>
  );
}

/** Mounted once by the host overlay root inside the plugin RPC provider. */
export function CompanionPetOverlay(props: PluginSurfaceProps) {
  const model = usePets();
  const open = useCallback(() => {
    if (model.state?.mainAgentId)
      props.navigation?.openAgent({ agentId: model.state.mainAgentId, serverId: props.host.id });
  }, [model.state?.mainAgentId, props.navigation, props.host.id]);
  if (!model.state?.mainAgentId || !props.navigation) return null;
  return <FloatingPet model={model} theme={props.theme} host={props.host} onPress={open} />;
}
export function PetsPanel(props: PluginScreenProps) {
  const model = usePets(),
    download = useRpc(petDownloadRpc),
    preview = useRpc(petPreviewRpc),
    catalogRpc = useRpc(petCatalogRpc);
  const [catalog, setCatalog] = useState<PetCatalogEntry[]>([]),
    [confirmation, setConfirmation] = useState<{ title: string; run(): Promise<Pets> } | null>(
      null,
    );
  const [chat, setChat] = useState(false),
    [zipPath, setZipPath] = useState(""),
    [previewPath, setPreviewPath] = useState("");
  const colors = props.theme.colors;
  const { setError } = model;
  useEffect(() => {
    let live = true;
    void catalogRpc({})
      .then((entries) => {
        if (live) setCatalog(entries);
        return undefined;
      })
      .catch((reason) => {
        if (live) setError(String(reason));
      });
    return () => {
      live = false;
    };
  }, [catalogRpc, setError]);
  const ask = useCallback(
    (title: string, run: () => Promise<Pets>) => setConfirmation({ title, run }),
    [],
  );
  const styles = useMemo(
    () => ({
      button: { padding: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 8 },
      card: { gap: 10, padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 10 },
      text: { color: colors.foreground },
      root: { flex: 1, backgroundColor: colors.surface0 },
      content: { padding: props.layout.compact ? 12 : 24, paddingBottom: 140, gap: 16 },
      heading: { color: colors.foreground, fontSize: 20 },
      danger: { color: colors.statusDanger },
    }),
    [colors, props.layout.compact],
  );
  const button = (label: string, onPress: () => void) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={model.pending}
      onPress={onPress}
      style={styles.button}
    >
      <Text style={styles.text}>{label}</Text>
    </Pressable>
  );
  const { card, text } = styles;
  const { command } = model;
  const importAndApply = useCallback(
    async (input: z.infer<typeof petsRpc.input>) => {
      const imported = await command(input),
        id = imported.pets.at(-1)?.id;
      return id ? command({ action: "select", id }) : imported;
    },
    [command],
  );
  const importZip = useCallback(
    (archiveBase64: string) =>
      ask("确认导入并应用本地宠物 ZIP？仅解析图片和元数据，不执行包内代码。", () =>
        importAndApply({ action: "import", archiveBase64, confirmed: true }),
      ),
    [ask, importAndApply],
  );
  const importPreview = useCallback(
    (id: string, imageBase64: string) =>
      ask("确认替换宠物预览图片？", () => preview({ id, imageBase64, confirmed: true })),
    [ask, preview],
  );
  const renderPet = (pet: Pet) => {
    return (
      <View key={pet.id} style={card}>
        <Text style={text}>
          {pet.name}
          {pet.id === model.pets.selectedId ? " · 使用中" : ""}
        </Text>
        <Text style={text}>{pet.description}</Text>
        <PetPreview pet={pet} />
        {button(`使用 ${pet.name}`, () => {
          void model.run(() => model.command({ action: "select", id: pet.id }));
        })}
        {button(`删除 ${pet.name}`, () =>
          ask(`确认删除 ${pet.name} 和本地素材？`, () =>
            model.command({ action: "delete", id: pet.id, confirmed: true }),
          ),
        )}
        {Platform.OS === "web" ? (
          <PetPreviewImport
            pet={pet}
            disabled={model.pending}
            onImport={importPreview}
            onError={setError}
          />
        ) : (
          button(`导入预览 ${pet.name}`, () =>
            ask("确认读取 daemon 上的预览图片绝对路径？", () =>
              preview({ id: pet.id, filePath: previewPath, confirmed: true }),
            ),
          )
        )}
      </View>
    );
  };
  const { openScreen } = props;
  const open = useCallback(() => {
    if (model.state?.mainAgentId) {
      if (props.navigation)
        props.navigation.openAgent({ agentId: model.state.mainAgentId, serverId: props.host.id });
      else setChat(true);
    } else openScreen({ screenId: "workbench", params: { section: "companion" } });
  }, [model.state?.mainAgentId, props.navigation, props.host.id, openScreen]);
  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.heading}>伙伴外观</Text>
        <Text style={text}>
          拖动浮动伙伴调整位置；悬停查看状态；点击进入真实伙伴会话。原生移动端仅在页面内移动，不覆盖其他应用。
        </Text>
        {model.error ? (
          <Text accessibilityRole="alert" style={styles.danger}>
            {model.error}
          </Text>
        ) : null}
        {button("刷新宠物", () => {
          model.setError("");
          void model.refresh();
        })}
        {confirmation ? (
          <View style={card}>
            <Text style={text}>{confirmation.title}</Text>
            {button("确认执行", () => {
              const operation = confirmation.run;
              setConfirmation(null);
              void model.run(operation);
            })}
            {button("取消", () => setConfirmation(null))}
          </View>
        ) : null}
        <View style={card}>
          <Text style={text}>内置像素伙伴</Text>
          <BuiltinPet color={colors.foreground} />
          {button("使用内置伙伴", () => {
            void model.run(() => model.command({ action: "select", id: "builtin" }));
          })}
        </View>
        {model.pets.pets.map(renderPet)}
        <View style={card}>
          <Text style={text}>导入本地 ZIP</Text>
          {Platform.OS === "web" ? (
            <WebPetImport
              label="导入宠物 ZIP"
              kind="zip"
              disabled={model.pending}
              onImport={importZip}
              onError={setError}
            />
          ) : (
            <View style={gapStyle}>
              <Text style={text}>
                路径位于当前连接的 daemon（{props.host.label}），不是手机本地文件。
              </Text>
              <TextInput
                accessibilityLabel="daemon 宠物 ZIP 绝对路径"
                value={zipPath}
                onChangeText={setZipPath}
                style={text}
              />
              {button("导入宠物 ZIP", () =>
                ask("确认读取并应用 daemon 上的宠物 ZIP 绝对路径？", () =>
                  importAndApply({ action: "import", filePath: zipPath, confirmed: true }),
                ),
              )}
              <TextInput
                accessibilityLabel="daemon 预览图片绝对路径"
                value={previewPath}
                onChangeText={setPreviewPath}
                style={text}
              />
            </View>
          )}
        </View>
        <View style={card}>
          <Text style={text}>已审核远程目录</Text>
          <Text style={text}>
            来源 codexpets.net；daemon 仅下载固定目录 ID，并核验大小、SHA-256 和包 ID。不接受任意
            URL。导入即应用。
          </Text>
          {catalog.map((entry) => (
            <View key={entry.id} style={catalogRowStyle}>
              <Text style={text}>
                {entry.name} · {(entry.bytes / 1024 / 1024).toFixed(1)} MB
              </Text>
              {button(`下载 ${entry.name}`, () =>
                ask(
                  `确认下载并应用 ${entry.name}（来源 codexpets.net，校验 SHA-256：${entry.sha256}）？`,
                  async () => {
                    await download({ id: entry.id, confirmed: true });
                    return command({ action: "select", id: entry.packageId });
                  },
                ),
              )}
            </View>
          ))}
        </View>
        {chat && model.state?.mainAgentId ? (
          <View style={chatStyle}>
            {button("关闭伙伴对话", () => setChat(false))}
            <AgentChat agentId={model.state.mainAgentId} />
          </View>
        ) : null}
      </ScrollView>
      <FloatingPet model={model} theme={props.theme} host={props.host} onPress={open} />
    </View>
  );
}
function PetsSidebar(props: PluginSidebarItemProps) {
  const { openScreen } = props;
  const open = useCallback(() => openScreen({ screenId: "companion-pets" }), [openScreen]);
  return <SidebarRow label="伙伴外观" onPress={open} />;
}
export function contributePets(client: PluginClientContext): () => void {
  const cleanups = [
    client.addScreen({ id: "companion-pets", title: "伙伴外观", Component: PetsPanel }),
    client.addSidebarFooterItem({
      id: "companion-pets",
      title: "伙伴外观",
      Component: PetsSidebar,
    }),
  ];
  return () => cleanups.toReversed().forEach((cleanup) => cleanup());
}
