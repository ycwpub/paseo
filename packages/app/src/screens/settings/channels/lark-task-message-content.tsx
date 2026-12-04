import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { isWeb } from "@/constants/platform";

export function LarkTaskMessageContent({ content }: { content: string }) {
  const [expanded, setExpanded] = useState(false);
  const toggle = useCallback(() => setExpanded((current) => !current), []);
  return (
    <View style={styles.container}>
      <Text
        style={[styles.message, expanded && styles.expanded]}
        numberOfLines={expanded ? undefined : 3}
        selectable={isWeb ? undefined : expanded}
        testID="lark-task-message-text"
      >
        {content || "（无文本内容）"}
      </Text>
      {content ? (
        <Button
          size="sm"
          variant="ghost"
          style={styles.toggle}
          aria-expanded={expanded}
          onPress={toggle}
        >
          {expanded ? "收起原始消息" : "查看原始消息"}
        </Button>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    gap: theme.spacing[1],
    minWidth: 0,
  },
  message: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    lineHeight: 20,
    ...(isWeb ? { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } : {}),
  },
  expanded: isWeb ? { userSelect: "text" } : {},
  toggle: {
    alignSelf: "flex-start",
  },
}));
