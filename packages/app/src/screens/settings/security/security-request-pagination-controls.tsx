import { useCallback } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { settingsStyles } from "@/styles/settings";

export const SECURITY_REQUEST_PAGE_SIZES = [10, 20, 50, 100] as const;

function PageSizeButton(props: {
  pageSize: number;
  selected: boolean;
  disabled?: boolean;
  onChange(pageSize: number): void;
}) {
  const { disabled, onChange, pageSize, selected } = props;
  const handlePress = useCallback(() => onChange(pageSize), [onChange, pageSize]);
  return (
    <Button
      size="sm"
      variant={selected ? "default" : "outline"}
      disabled={disabled}
      onPress={handlePress}
    >
      {pageSize}
    </Button>
  );
}

export function SecurityRequestPaginationControls(props: {
  page: number;
  pageSize: number;
  hasNext: boolean;
  disabled?: boolean;
  onPrevious(): void;
  onNext(): void;
  onPageSizeChange(pageSize: number): void;
}) {
  return (
    <View style={styles.container}>
      <View style={styles.pageSizes}>
        <Text style={settingsStyles.rowHint}>每页条数</Text>
        {SECURITY_REQUEST_PAGE_SIZES.map((pageSize) => (
          <PageSizeButton
            key={pageSize}
            pageSize={pageSize}
            selected={props.pageSize === pageSize}
            disabled={props.disabled}
            onChange={props.onPageSizeChange}
          />
        ))}
      </View>
      <View style={styles.navigation}>
        <Text style={settingsStyles.rowHint}>第 {props.page} 页</Text>
        <Button
          size="sm"
          variant="outline"
          disabled={props.disabled || props.page <= 1}
          onPress={props.onPrevious}
        >
          上一页
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={props.disabled || !props.hasNext}
          onPress={props.onNext}
        >
          下一页
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
    justifyContent: "space-between",
    padding: theme.spacing[3],
  },
  pageSizes: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  navigation: {
    alignItems: "center",
    flexDirection: "row",
    gap: theme.spacing[2],
  },
}));
