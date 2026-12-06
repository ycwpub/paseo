const WHEEL_DELTA_MODE_LINE = 1;
const WHEEL_DELTA_MODE_PAGE = 2;
const WHEEL_LINE_HEIGHT_PX = 16;

export interface WorkspaceTabsWheelScrollInput {
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  shiftKey: boolean;
  ctrlKey: boolean;
}

export interface WorkspaceTabsWheelScrollResult {
  scrollLeft: number;
  handled: boolean;
}

export interface WorkspaceTabsScrollElement {
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
  addEventListener: (
    type: string,
    listener: (event: unknown) => void,
    options?: { passive?: boolean },
  ) => void;
  removeEventListener: (type: string, listener: (event: unknown) => void) => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Leave horizontal, modifier and edge gestures with the browser. */
export function resolveWorkspaceTabsWheelScroll(
  input: WorkspaceTabsWheelScrollInput,
): WorkspaceTabsWheelScrollResult {
  const maxScrollLeft = Math.max(0, input.scrollWidth - input.clientWidth);
  const currentScrollLeft = clamp(input.scrollLeft, 0, maxScrollLeft);
  if (maxScrollLeft <= 0 || input.shiftKey || input.ctrlKey || input.deltaX !== 0) {
    return { scrollLeft: currentScrollLeft, handled: false };
  }
  let delta = input.deltaY;
  if (input.deltaMode === WHEEL_DELTA_MODE_LINE) {
    delta *= WHEEL_LINE_HEIGHT_PX;
  } else if (input.deltaMode === WHEEL_DELTA_MODE_PAGE) {
    delta *= input.clientWidth;
  }
  const nextScrollLeft = clamp(currentScrollLeft + delta, 0, maxScrollLeft);
  return { scrollLeft: nextScrollLeft, handled: nextScrollLeft !== currentScrollLeft };
}

/** React Native Web exposes its overflowing element through the ScrollView handle. */
export function resolveWorkspaceTabsScrollElement(
  handle: unknown,
): WorkspaceTabsScrollElement | null {
  if (!handle || typeof handle !== "object") return null;
  const getScrollableNode = (handle as { getScrollableNode?: () => unknown }).getScrollableNode;
  const candidate =
    typeof getScrollableNode === "function" ? getScrollableNode.call(handle) : handle;
  if (
    !candidate ||
    typeof candidate !== "object" ||
    typeof (candidate as { addEventListener?: unknown }).addEventListener !== "function" ||
    typeof (candidate as { removeEventListener?: unknown }).removeEventListener !== "function"
  ) {
    return null;
  }
  return candidate as WorkspaceTabsScrollElement;
}
