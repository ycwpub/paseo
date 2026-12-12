import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { isWeb } from "@/constants/platform";
import { formatLarkTaskMessageBody } from "./lark-task-message-body";

export function LarkTaskMessageContent({
  content,
  rawMessage,
}: {
  content: string;
  rawMessage?: Record<string, unknown> | null;
}) {
  const [textExpanded, setTextExpanded] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [rawExpanded, setRawExpanded] = useState(false);
  const messageBody = useMemo(
    () => formatLarkTaskMessageBody(content, rawMessage),
    [content, rawMessage],
  );
  const toggleText = useCallback(() => setTextExpanded((current) => !current), []);
  const toggle = useCallback(() => setExpanded((current) => !current), []);
  const toggleRaw = useCallback(() => setRawExpanded((current) => !current), []);
  return (
    <View style={styles.container}>
      <Text style={styles.label}>{"消息文本（{{message_text}}）"}</Text>
      <Text
        style={[styles.message, textExpanded && styles.expanded]}
        numberOfLines={textExpanded ? undefined : 3}
        selectable={isWeb ? undefined : textExpanded}
        testID="lark-task-message-normalized-text"
      >
        {content || "（无消息文本）"}
      </Text>
      {content ? (
        <Button
          size="sm"
          variant="ghost"
          style={styles.toggle}
          aria-expanded={textExpanded}
          onPress={toggleText}
        >
          {textExpanded ? "收起消息文本" : "展开消息文本"}
        </Button>
      ) : null}
      <Text style={styles.label}>
        {typeof rawMessage?.type === "number" ? "消息内容" : "消息内容（content JSON）"}
      </Text>
      <Text
        style={[styles.message, expanded && styles.expanded]}
        numberOfLines={expanded ? undefined : 3}
        selectable={isWeb ? undefined : expanded}
        testID="lark-task-message-text"
      >
        {messageBody || "（无消息内容）"}
      </Text>
      {messageBody ? (
        <Button
          size="sm"
          variant="ghost"
          style={styles.toggle}
          aria-expanded={expanded}
          onPress={toggle}
        >
          {expanded ? "收起消息内容" : "展开消息内容"}
        </Button>
      ) : null}
      {rawMessage != null ? (
        <>
          <Button
            size="sm"
            variant="ghost"
            style={styles.toggle}
            aria-expanded={rawExpanded}
            onPress={toggleRaw}
          >
            {rawExpanded ? "收起原始消息" : "查看原始消息"}
          </Button>
          {rawExpanded ? (
            <Text
              style={[styles.message, styles.expanded]}
              selectable={isWeb ? undefined : true}
              testID="lark-task-message-json"
            >
              {JSON.stringify(rawMessage, null, 2)}
            </Text>
          ) : null}
        </>
      ) : (
        <Text style={styles.missing}>原始消息 JSON 未留存</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    gap: theme.spacing[1],
    minWidth: 0,
  },
  label: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  message: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    lineHeight: 20,
    ...(isWeb ? { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } : {}),
  },
  expanded: isWeb ? { userSelect: "text" } : {},
  missing: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  toggle: {
    alignSelf: "flex-start",
  },
}));
