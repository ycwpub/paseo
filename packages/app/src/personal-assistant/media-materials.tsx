/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Typed material forms. */
import { useState } from "react";
import type { Recording } from "@getpaseo/protocol/personal-media";
import { usePersonaAction } from "./context";
import { requestKey } from "./rpc";
import { Button, Card, Choices, Feedback, Input, Text, styles } from "./ui";
export function RecordingMaterials({ recording: r }: { recording: Recording }) {
  const action = usePersonaAction("personal-media");
  const [kind, setKind] = useState("document");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");
  const [sharer, setSharer] = useState("");
  const [atMs, setAtMs] = useState("");
  const target = { id: r.id, expectedRevision: r.revision };
  return (
    <Card>
      {(r.materials ?? []).map((m) => (
        <Card key={m.id}>
          <Text style={styles.text}>
            {m.title} · {m.kind} · {m.sharer}
          </Text>
          <Text style={styles.text}>{m.text}</Text>
          <Text style={styles.muted}>
            {m.url} · {m.atMs ?? ""}
          </Text>
          <Button
            disabled={!action.available("recordings.materials")}
            onPress={() =>
              action.act("recordings.materials", {
                ...target,
                materials: r.materials!.filter((v) => v.id !== m.id),
              })
            }
          >
            移除材料：{m.title}
          </Button>
        </Card>
      ))}
      <Choices
        label="会议材料类型"
        value={kind}
        onChange={setKind}
        values={[
          ["document", "文档"],
          ["image", "图片"],
          ["link", "链接"],
          ["file", "文件"],
        ]}
      />
      <Input label="会议材料标题" value={title} onChange={setTitle} />
      <Input label="会议材料文本" value={text} onChange={setText} multiline />
      <Input label="会议材料 HTTPS 链接" value={url} onChange={setUrl} />
      <Input label="会议材料分享者" value={sharer} onChange={setSharer} />
      <Input label="会议材料时间（毫秒，可选）" value={atMs} onChange={setAtMs} />
      <Button
        disabled={
          !title.trim() ||
          (!!url && !url.startsWith("https://")) ||
          (!!atMs &&
            (!Number.isSafeInteger(Number(atMs)) ||
              Number(atMs) < 0 ||
              Number(atMs) > 172800000)) ||
          (r.materials?.length ?? 0) >= 100 ||
          !action.available("recordings.materials")
        }
        onPress={() =>
          action.act(
            "recordings.materials",
            {
              ...target,
              materials: [
                ...(r.materials ?? []),
                {
                  id: requestKey("material"),
                  title,
                  kind,
                  ...(text ? { text } : {}),
                  ...(url ? { url } : {}),
                  ...(sharer ? { sharer } : {}),
                  ...(atMs ? { atMs: Number(atMs) } : {}),
                },
              ],
            },
            () => {
              setTitle("");
              setText("");
              setUrl("");
            },
          )
        }
      >
        添加会议材料
      </Button>
      <Feedback {...action} />
    </Card>
  );
}
