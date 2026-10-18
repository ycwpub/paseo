import { useCallback, useMemo, type ReactElement } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";
import DraggableFlatList, { type RenderItemParams } from "react-native-draggable-flatlist";
import type { DraggableRenderItemInfo } from "@/components/draggable-list.types";

interface SortablePluginGridProps<T> {
  data: T[];
  keyExtractor: (item: T, index: number) => string;
  renderItem: (info: DraggableRenderItemInfo<T>) => ReactElement;
  onDragEnd: (data: T[]) => void;
  style?: StyleProp<ViewStyle>;
}

export function SortablePluginGrid<T>({
  data,
  keyExtractor,
  renderItem,
  onDragEnd,
  style,
}: SortablePluginGridProps<T>) {
  const safeData = useMemo(() => data.filter((item): item is T => item != null), [data]);
  const handleDragEnd = useCallback(
    ({ data: reordered }: { data: T[] }) => onDragEnd(reordered),
    [onDragEnd],
  );
  const handleKeyExtractor = useCallback(
    (item: T, index: number) =>
      item == null ? `missing-plugin-entry-${index}` : keyExtractor(item, index),
    [keyExtractor],
  );
  const handleRenderItem = useCallback(
    ({ item, drag, isActive, getIndex }: RenderItemParams<T>) =>
      item == null ? (
        <View />
      ) : (
        renderItem({
          item,
          index: getIndex() ?? 0,
          drag,
          isActive,
        })
      ),
    [renderItem],
  );

  return (
    <View style={style}>
      <DraggableFlatList
        data={safeData}
        keyExtractor={handleKeyExtractor}
        numColumns={4}
        scrollEnabled={false}
        activationDistance={12}
        onDragEnd={handleDragEnd}
        renderItem={handleRenderItem}
      />
    </View>
  );
}
