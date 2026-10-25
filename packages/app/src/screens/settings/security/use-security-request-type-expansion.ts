import { useCallback, useState } from "react";

export interface SecurityRequestTypeExpansion {
  isCollapsed(nodeId: string): boolean;
  toggle(nodeId: string): void;
  expandAll(): void;
  collapseAll(): void;
}

export function useSecurityRequestTypeExpansion(): SecurityRequestTypeExpansion {
  const [state, setState] = useState(() => ({
    collapsedByDefault: true,
    overrides: new Set<string>(),
  }));
  const isCollapsed = useCallback(
    (nodeId: string) => state.collapsedByDefault !== state.overrides.has(nodeId),
    [state],
  );
  const toggle = useCallback((nodeId: string) => {
    setState((current) => {
      const overrides = new Set(current.overrides);
      if (overrides.has(nodeId)) overrides.delete(nodeId);
      else overrides.add(nodeId);
      return { ...current, overrides };
    });
  }, []);
  const expandAll = useCallback(() => {
    setState({ collapsedByDefault: false, overrides: new Set() });
  }, []);
  const collapseAll = useCallback(() => {
    setState({ collapsedByDefault: true, overrides: new Set() });
  }, []);
  return { isCollapsed, toggle, expandAll, collapseAll };
}
