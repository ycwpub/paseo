import {
  createElement,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent,
  type KeyboardEvent,
  type ChangeEvent,
} from "react";

interface Point {
  x: number;
  y: number;
}
interface Gesture {
  id: number;
  start: Point;
  point: Point;
  moved: boolean;
  target: HTMLButtonElement;
}
const size = 104;
const margin = 12;
function clamp(point: Point): Point {
  return {
    x: Math.max(margin, Math.min(point.x, window.innerWidth - size - margin)),
    y: Math.max(margin, Math.min(point.y, window.innerHeight - size - margin)),
  };
}
function restore(hostId: string): Point {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(`paseo:pet-position:${hostId}`) ?? "null");
    if (
      raw &&
      typeof raw === "object" &&
      "x" in raw &&
      "y" in raw &&
      typeof raw.x === "number" &&
      typeof raw.y === "number" &&
      Number.isFinite(raw.x) &&
      Number.isFinite(raw.y)
    )
      return clamp({ x: raw.x * window.innerWidth, y: raw.y * window.innerHeight });
  } catch {
    /* Storage may be unavailable in private browsing. */
  }
  return clamp({ x: window.innerWidth - size - margin, y: window.innerHeight * 0.4 });
}
function persist(hostId: string, point: Point) {
  try {
    localStorage.setItem(
      `paseo:pet-position:${hostId}`,
      JSON.stringify({ x: point.x / window.innerWidth, y: point.y / window.innerHeight }),
    );
  } catch {
    /* The sprite remains movable when storage is unavailable. */
  }
}
export function usePetReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reduced;
}
export interface WebPetFloatProps {
  hostId: string;
  label: string;
  bubble: string;
  onPress(): void;
  children?: ReactNode;
  foreground?: string;
  background?: string;
}
export function WebPetFloat({
  hostId,
  label,
  bubble,
  onPress,
  children,
  foreground = "#222",
  background = "#fff",
}: WebPetFloatProps) {
  const [point, setPoint] = useState(() => restore(hostId));
  const [hover, setHover] = useState(false),
    [focus, setFocus] = useState(false),
    [dragging, setDragging] = useState(false);
  const gesture = useRef<Gesture | null>(null);
  const suppressClick = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setPoint(restore(hostId));
    const resize = () => setPoint(restore(hostId));
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      const current = gesture.current;
      gesture.current = null;
      if (current?.target.hasPointerCapture?.(current.id))
        current.target.releasePointerCapture(current.id);
    };
  }, [hostId]);
  const down = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || gesture.current || !root.current) return;
    suppressClick.current = false;
    gesture.current = {
      id: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      point,
      moved: false,
      target: event.currentTarget,
    };
    // Capture on the button before a fast pointer can leave its hit area. Clicks still target it.
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId) return;
    const dx = event.clientX - current.start.x,
      dy = event.clientY - current.start.y;
    if (!current.moved && Math.hypot(dx, dy) < 6) return;
    if (!current.moved) {
      current.moved = true;
      setDragging(true);
    }
    event.preventDefault();
    setPoint(clamp({ x: current.point.x + dx, y: current.point.y + dy }));
  };
  const end = (event: PointerEvent<HTMLDivElement>, canceled = false) => {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId) return;
    gesture.current = null;
    setDragging(false);
    if (current.moved) {
      suppressClick.current = true;
      const next = canceled
        ? current.point
        : clamp({
            x: current.point.x + event.clientX - current.start.x,
            y: current.point.y + event.clientY - current.start.y,
          });
      setPoint(next);
      if (!canceled) persist(hostId, next);
    }
    if (!current.target.hasPointerCapture || current.target.hasPointerCapture(current.id))
      current.target.releasePointerCapture?.(current.id);
  };
  const key = (event: KeyboardEvent<HTMLButtonElement>) => {
    suppressClick.current = false;
    const offsets: Record<string, Point> = {
      ArrowLeft: { x: -16, y: 0 },
      ArrowRight: { x: 16, y: 0 },
      ArrowUp: { x: 0, y: -16 },
      ArrowDown: { x: 0, y: 16 },
    };
    const offset = offsets[event.key];
    if (offset) {
      event.preventDefault();
      const next = clamp({ x: point.x + offset.x, y: point.y + offset.y });
      setPoint(next);
      persist(hostId, next);
    }
    if (event.key === "Escape" && gesture.current) {
      const current = gesture.current;
      gesture.current = null;
      setPoint(current.point);
      setDragging(false);
      suppressClick.current = true;
      if (current.target.hasPointerCapture?.(current.id))
        current.target.releasePointerCapture(current.id);
    }
  };
  return createElement(
    "div",
    {
      ref: root,
      "data-testid": "pet-float",
      "data-dragging": dragging || undefined,
      style: {
        position: "fixed",
        left: point.x,
        top: point.y,
        width: size,
        height: size,
        zIndex: 100,
        color: foreground,
      },
      onPointerMove: move,
      onPointerUp: (event: PointerEvent<HTMLDivElement>) => end(event),
      onPointerCancel: (event: PointerEvent<HTMLDivElement>) => end(event, true),
      onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => end(event, true),
      onPointerEnter: () => setHover(true),
      onPointerLeave: () => setHover(false),
      onDragStart: (event: { preventDefault(): void }) => event.preventDefault(),
      onFocus: () => setFocus(true),
      onBlur: () => setFocus(false),
    },
    (hover || focus) && !dragging
      ? createElement(
          "div",
          {
            role: "status",
            "aria-live": "polite",
            style: {
              position: "absolute",
              bottom: point.y < 80 ? undefined : size,
              top: point.y < 80 ? size : undefined,
              right: point.x < 160 ? undefined : 0,
              left: point.x < 160 ? 0 : undefined,
              width: Math.min(240, window.innerWidth - margin * 2),
              padding: 10,
              border: "1px solid currentColor",
              borderRadius: 12,
              background,
              overflowWrap: "anywhere",
              boxSizing: "border-box",
            },
          },
          bubble,
        )
      : null,
    createElement(
      "button",
      {
        type: "button",
        "aria-label": label,
        title: "拖动伙伴调整位置；方向键移动；点击对话",
        onPointerDown: down,
        onKeyDown: key,
        onClick: () => {
          if (suppressClick.current) {
            suppressClick.current = false;
            return;
          }
          onPress();
        },
        style: {
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: size,
          height: size,
          padding: 0,
          border: 0,
          background: "transparent",
          color: "inherit",
          cursor: dragging ? "grabbing" : "grab",
          touchAction: "none",
          userSelect: "none",
        },
      },
      children,
    ),
  );
}

export interface WebPetImportProps {
  label: string;
  kind: "zip" | "preview";
  disabled: boolean;
  onImport(base64: string): void;
  onError(message: string): void;
}
export function WebPetImport({ label, kind, disabled, onImport, onError }: WebPetImportProps) {
  const current = useRef(0);
  const [reading, setReading] = useState(false);
  useEffect(
    () => () => {
      current.current++;
    },
    [],
  );
  const change = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || disabled || reading) return;
    const limit = (kind === "zip" ? 24 : 20) * 1024 * 1024;
    if (
      file.size === 0 ||
      file.size > limit ||
      (kind === "preview"
        ? !/\.(png|webp)$/i.test(file.name) || !["", "image/png", "image/webp"].includes(file.type)
        : !/\.zip$/i.test(file.name))
    ) {
      onError("请选择大小合适的 ZIP / PNG / WebP 文件");
      return;
    }
    const token = ++current.current;
    setReading(true);
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener("load", () => {
          const value = reader.result;
          if (typeof value !== "string" || !value.includes(";base64,"))
            reject(new Error("文件读取失败"));
          else resolve(value.slice(value.indexOf(",") + 1));
        });
        reader.addEventListener("error", () => reject(new Error("文件读取失败")));
        reader.addEventListener("abort", () => reject(new Error("文件读取取消")));
        reader.readAsDataURL(file);
      });
      if (token === current.current) onImport(base64);
    } catch (error) {
      if (token === current.current)
        onError(error instanceof Error ? error.message : String(error));
    } finally {
      if (token === current.current) setReading(false);
    }
  };
  return createElement(
    "label",
    { style: { display: "block", padding: 8 } },
    label,
    createElement("input", {
      type: "file",
      accept: kind === "zip" ? ".zip" : ".png,.webp",
      "aria-label": label,
      disabled: disabled || reading,
      onChange: change,
    }),
  );
}
