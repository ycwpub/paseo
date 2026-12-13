/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- Structured avatar preferences. */
import { useState } from "react";
import { Image } from "react-native";
import Svg, { Circle, Path, Rect } from "react-native-svg";
import type { AvatarPackInfo } from "@getpaseo/protocol/personal-experience";
import { usePersonaAction, usePersonaQuery } from "./context";
import { Button, Choices, Feedback, Panel, Text, styles } from "./ui";
const presets = [
  ["persona", "经典"],
  ["persona-visor", "面罩"],
  ["persona-circuit", "电路"],
  ["persona-pixel", "像素"],
  ["persona-facet", "切面"],
  ["persona-blob", "圆润"],
] as const;
export function ExperienceSettings() {
  const settings = usePersonaQuery<{ revision: number; avatar: string }>(
    "personal-experience",
    "getSettings",
  );
  const packs = usePersonaQuery<AvatarPackInfo[]>("personal-experience", "avatars.list");
  const action = usePersonaAction("personal-experience");
  const [selected, setSelected] = useState<string>();
  const [size, setSize] = useState("56");
  const avatar = selected ?? settings.data?.avatar ?? "persona";
  const pack = packs.data?.find((p) => p.id === avatar);
  return (
    <Panel title="持久头像设置">
      <Choices
        label="主机头像预设或安装包"
        value={avatar}
        values={[...presets, ...(packs.data ?? []).map((p) => [p.id, p.manifest.name] as const)]}
        onChange={setSelected}
      />
      <Choices
        label="本页预览大小（主机不存储）"
        value={size}
        values={[
          ["32", "小"],
          ["56", "中"],
          ["80", "大"],
        ]}
        onChange={setSize}
      />
      {pack ? (
        <PackPreview key={pack.rev} pack={pack} size={Number(size)} />
      ) : (
        <PresetPreview avatar={avatar} size={Number(size)} />
      )}
      <Button
        disabled={!settings.data || !selected || !action.available("setSettings")}
        onPress={() =>
          action.act("setSettings", { expectedRevision: settings.data!.revision, avatar }, () =>
            setSelected(undefined),
          )
        }
      >
        保存主机头像
      </Button>
      <Text style={styles.muted}>
        头像 ID
        持久保存；安装包的等级由主机来源选择。本页大小仅预览，来源未提供等级覆写或大小持久化操作。
      </Text>
      <Feedback {...settings} />
      <Feedback {...packs} />
      <Feedback {...action} />
    </Panel>
  );
}
function PresetPreview({ avatar, size }: { avatar: string; size: number }) {
  let shape = (
    <Rect
      x={12}
      y={avatar === "persona-visor" ? 24 : 16}
      width={40}
      height={avatar === "persona-visor" ? 20 : 36}
      rx={avatar === "persona-blob" ? 18 : 10}
      fill="#6474a4"
    />
  );
  if (avatar === "persona-pixel")
    shape = <Path d="M16 16h32v32H16zM8 24h8v16H8zM48 24h8v16h-8z" fill="#6474a4" />;
  if (avatar === "persona-facet") shape = <Path d="M32 8L56 28 44 54 20 54 8 28z" fill="#6474a4" />;
  return (
    <Svg width={size} height={size} viewBox="0 0 64 64" accessibilityLabel={`预设头像：${avatar}`}>
      <Circle cx={32} cy={32} r={30} fill="#e7ecf7" />
      {shape}
      <Circle cx={24} cy={31} r={4} fill="white" />
      <Circle cx={40} cy={31} r={4} fill="white" />
      {avatar === "persona-circuit" && (
        <Path d="M32 16V4M12 36H2M52 36h10" stroke="#6474a4" strokeWidth={3} />
      )}
    </Svg>
  );
}
function PackPreview({ pack, size }: { pack: AvatarPackInfo; size: number }) {
  const names = Object.entries(pack.manifest.avatar.sizes);
  const [chosen, setChosen] = useState(names[0]?.[0] ?? "");
  const name = pack.manifest.avatar.sizes[chosen];
  const file = usePersonaQuery<{ bytesBase64: string; rev: string }>(
    "personal-experience",
    "avatars.file",
    { id: pack.id, name, revision: pack.rev },
    !!name,
  );
  const safe =
    file.data &&
    file.data.rev === pack.rev &&
    name.endsWith(".png") &&
    file.data.bytesBase64.startsWith("iVBORw0KGgo") &&
    file.data.bytesBase64.length < 6 * 1024 * 1024;
  return (
    <>
      <Choices
        label="安装包图像尺寸"
        value={chosen}
        values={names.map(([key]) => [key, key] as const)}
        onChange={setChosen}
      />
      <Text style={styles.muted}>
        {pack.manifest.name} · {pack.rev} · {pack.bytes} bytes
      </Text>
      {safe && (
        <Image
          accessibilityLabel={`安装包头像：${pack.manifest.name}`}
          source={{ uri: `data:image/png;base64,${file.data!.bytesBase64}` }}
          style={{ width: size, height: size }}
        />
      )}
      {file.data && !safe && <Text style={styles.error}>来源图像格式不支持，未加载。</Text>}
      <Feedback {...file} />
    </>
  );
}
