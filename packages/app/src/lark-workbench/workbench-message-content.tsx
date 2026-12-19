import { useCallback, useEffect, useMemo, useState } from "react";
import { Image, Text, View } from "react-native";
import type {
  LarkWorkbenchAction,
  LarkWorkbenchImage,
  LarkWorkbenchMessage,
  LarkWorkbenchResponse,
} from "@getpaseo/protocol/channel/lark/workbench-types";
import { openExternalUrl } from "@/utils/open-external-url";
import { useWorkbenchStyles } from "./styles";
import { splitWorkbenchLinks } from "./workbench-media";

type WorkbenchRequest = (action: LarkWorkbenchAction) => Promise<LarkWorkbenchResponse>;

const imageCache = new Map<string, string>();

function WorkbenchMessageImage({
  accountId,
  messageId,
  image,
  request,
}: {
  accountId: string;
  messageId: string;
  image: LarkWorkbenchImage;
  request: WorkbenchRequest;
}) {
  const styles = useWorkbenchStyles();
  const cacheKey = `${accountId}:${messageId}:${image.key}`;
  const [uri, setUri] = useState<string | null>(() => imageCache.get(cacheKey) ?? null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (uri) return;
    let active = true;
    setFailed(false);
    void request({ op: "image", accountId, messageId, key: image.key })
      .then((response) => {
        const resource = response.resource;
        if (!resource) return null;
        const dataUri = `data:${resource.mimeType};base64,${resource.dataBase64}`;
        imageCache.set(cacheKey, dataUri);
        if (active) setUri(dataUri);
        return dataUri;
      })
      .catch(() => {
        if (active) setFailed(true);
        return null;
      });
    return () => {
      active = false;
    };
  }, [accountId, cacheKey, image.key, messageId, request, uri]);
  const source = useMemo(() => ({ uri: uri ?? "" }), [uri]);
  if (failed)
    return (
      <View style={styles.imageFallback}>
        <Text style={styles.muted}>图片加载失败</Text>
      </View>
    );
  if (!uri)
    return (
      <View style={styles.imageFallback}>
        <Text style={styles.muted}>图片加载中…</Text>
      </View>
    );
  return (
    <Image
      source={source}
      style={styles.messageImage}
      resizeMode="cover"
      accessibilityLabel="飞书消息图片"
    />
  );
}

function WorkbenchMessageLink({
  url,
  text,
  style,
}: {
  url: string;
  text: string;
  style: ReturnType<typeof useWorkbenchStyles>["link"];
}) {
  const handlePress = useCallback(() => void openExternalUrl(url), [url]);
  return (
    <Text accessibilityRole="link" style={style} onPress={handlePress}>
      {text}
    </Text>
  );
}

export function WorkbenchMessageContent({
  message,
  accountId,
  request,
}: {
  message: LarkWorkbenchMessage;
  accountId: string;
  request: WorkbenchRequest;
}) {
  const styles = useWorkbenchStyles();
  if (message.deleted) return <Text style={styles.text}>消息已撤回</Text>;
  const images = message.images ?? [];
  return (
    <View style={styles.messageBody}>
      {message.content ? (
        <Text selectable style={styles.text}>
          {splitWorkbenchLinks(message.content).map((segment) =>
            segment.url ? (
              <WorkbenchMessageLink
                key={`url:${segment.url}:${segment.text}`}
                url={segment.url}
                text={segment.text}
                style={styles.link}
              />
            ) : (
              <Text key={`text:${segment.text}`}>{segment.text}</Text>
            ),
          )}
        </Text>
      ) : null}
      {images.length ? (
        <View style={styles.imageRow}>
          {images.map((image) => (
            <WorkbenchMessageImage
              key={image.key}
              accountId={accountId}
              messageId={message.messageId}
              image={image}
              request={request}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}
