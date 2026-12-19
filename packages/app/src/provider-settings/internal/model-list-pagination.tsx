/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Pager buttons bind to the current page callbacks. */
import { Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import type { AggregatorStyles } from "./model-aggregator-host";

export const MODEL_LIST_PAGE_SIZE = 10;

export interface ModelListPage<T> {
  pageCount: number;
  currentPage: number;
  visible: T[];
  matchedCount: number;
}

export function paginateModelList<T>(
  items: T[],
  query: string,
  matches: (item: T, needle: string) => boolean,
  page: number,
): ModelListPage<T> {
  const needle = query.trim().toLocaleLowerCase();
  const matched = needle ? items.filter((item) => matches(item, needle)) : items;
  const pageCount = Math.max(1, Math.ceil(matched.length / MODEL_LIST_PAGE_SIZE));
  const currentPage = Math.min(Math.max(0, page), pageCount - 1);
  const start = currentPage * MODEL_LIST_PAGE_SIZE;
  return {
    pageCount,
    currentPage,
    visible: matched.slice(start, start + MODEL_LIST_PAGE_SIZE),
    matchedCount: matched.length,
  };
}

export function ModelListPager({
  currentPage,
  pageCount,
  onPrevious,
  onNext,
  styles,
  testIDPrefix,
}: {
  currentPage: number;
  pageCount: number;
  onPrevious: () => void;
  onNext: () => void;
  styles: AggregatorStyles;
  testIDPrefix: string;
}) {
  if (pageCount <= 1) return null;
  return (
    <View style={styles.row}>
      <Button
        size="sm"
        variant="outline"
        onPress={onPrevious}
        disabled={currentPage <= 0}
        testID={`${testIDPrefix}-prev`}
      >
        上一页
      </Button>
      <Text style={styles.hint} testID={`${testIDPrefix}-status`}>
        第 {currentPage + 1} / {pageCount} 页
      </Text>
      <Button
        size="sm"
        variant="outline"
        onPress={onNext}
        disabled={currentPage >= pageCount - 1}
        testID={`${testIDPrefix}-next`}
      >
        下一页
      </Button>
    </View>
  );
}
