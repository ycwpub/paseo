import { useEffect, useMemo, useRef } from "react";
import { useSessionStore } from "@/stores/session-store";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { createMacDockBadgeCountSelector } from "@/utils/desktop-badge-state";
import { clearDesktopAttention } from "./desktop-attention";

export function shouldClearDesktopAttention(
  previousCount: number | undefined,
  nextCount: number | undefined,
): boolean {
  return previousCount !== undefined && nextCount === undefined;
}

export function useClearDesktopAttentionWhenRead(): void {
  const showBackground = useSidebarViewStore((state) => state.showBackground);
  const selectCount = useMemo(
    () => createMacDockBadgeCountSelector({ showBackground }),
    [showBackground],
  );
  const nextCount = useSessionStore(selectCount);
  const previousCountRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (shouldClearDesktopAttention(previousCountRef.current, nextCount)) {
      clearDesktopAttention();
    }
    previousCountRef.current = nextCount;
  }, [nextCount]);
}
