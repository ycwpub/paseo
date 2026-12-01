import React from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

export interface DocumentPreviewProps {
  serverId: string;
  workspaceRoot: string;
  path: string;
  revision?: string | number;
  active: boolean;
}
export function DocumentPreview(_props: DocumentPreviewProps) {
  return (
    <View style={styles.unavailable}>
      <Text>
        请在桌面或浏览器中打开本地 PDF / Office
        预览；移动端暂不支持内嵌文档查看。文件不会上传到外部服务。
      </Text>
    </View>
  );
}
const styles = StyleSheet.create((theme) => ({
  unavailable: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    padding: 16,
    backgroundColor: theme.colors.surface0,
  },
}));
