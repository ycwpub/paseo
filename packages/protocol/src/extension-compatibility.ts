import { z } from "zod";

export const ExtensionIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
export const ExtensionVersionSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$/)
  .max(128);
export const ExtensionDigestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);
export const ExtensionPointSchema = z.enum([
  "connectors",
  "channels",
  "ui",
  "secret_providers",
  "cloud_hosts",
  "disk_offload",
  "code_intelligence",
  "voice",
  "speech",
  "transcription",
  "computer",
  "shortcuts",
  "widgets",
  "iphone",
  "agent_sources",
  "usage",
  "quota",
]);
export type ExtensionPoint = z.infer<typeof ExtensionPointSchema>;
export const ExtensionContributionSchema = z
  .object({
    point: ExtensionPointSchema,
    id: ExtensionIdSchema,
    version: z.number().int().min(1).max(100),
    methods: z
      .array(
        z
          .string()
          .regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/)
          .max(100),
      )
      .max(64),
  })
  .strict();
export const ExtensionManifestSchema = z
  .object({
    protocol: z.literal(1),
    id: ExtensionIdSchema,
    version: ExtensionVersionSchema,
    command: z.array(z.string().min(1).max(4096)).min(1).max(32),
    contributes: z.array(ExtensionContributionSchema).max(128),
    dependencies: z
      .record(ExtensionIdSchema, ExtensionVersionSchema)
      .refine((v) => Object.keys(v).length <= 64),
  })
  .strict()
  .superRefine((v, ctx) => {
    const ids = new Set<string>();
    for (const c of v.contributes) {
      const key = `${c.point}:${c.id}`;
      if (ids.has(key)) ctx.addIssue({ code: "custom", message: "Duplicate contribution" });
      ids.add(key);
    }
    if (v.dependencies[v.id]) ctx.addIssue({ code: "custom", message: "Self dependency" });
  });
export type ExtensionManifest = z.infer<typeof ExtensionManifestSchema>;

/** A deliberately smaller UI dialect than Persona UI15; never evaluates scripts or HTML. */
export interface ExtensionView {
  kind: "column" | "row" | "text" | "input" | "button";
  id?: string;
  text?: string;
  action?: { contribution: string; method: string };
  children?: ExtensionView[];
}
const viewNode: z.ZodType<ExtensionView> = z.lazy(() =>
  z
    .object({
      kind: z.enum(["column", "row", "text", "input", "button"]),
      id: ExtensionIdSchema.optional(),
      text: z.string().max(8000).optional(),
      action: z
        .object({
          contribution: z.string().min(1).max(130),
          method: z.string().min(1).max(100),
        })
        .strict()
        .optional(),
      children: z.array(viewNode).max(64).optional(),
    })
    .strict(),
);
export function assertBoundedJson(value: unknown, bytes = 1_048_576): void {
  const stack: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  let nodes = 0;
  while (stack.length) {
    const item = stack.pop()!;
    if (++nodes > 10000 || item.depth > 16) throw new Error("JSON structure exceeds bounds");
    if (item.value && typeof item.value === "object") {
      for (const child of Object.values(item.value))
        stack.push({ value: child, depth: item.depth + 1 });
    } else if (typeof item.value === "number" && !Number.isFinite(item.value))
      throw new Error("Invalid JSON number");
    else if (!["string", "number", "boolean"].includes(typeof item.value) && item.value !== null)
      throw new Error("Invalid JSON value");
  }
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > bytes)
    throw new Error("JSON payload exceeds bounds");
}
export const ExtensionViewSchema = viewNode.superRefine((value, ctx) => {
  try {
    assertBoundedJson(value, 128 * 1024);
    const parsed = viewNode.parse(value);
    const stack = [parsed];
    let count = 0;
    while (stack.length) {
      const node = stack.pop()!;
      if (++count > 256) throw new Error("Too many UI nodes");
      if (node.children?.length && !["row", "column"].includes(node.kind))
        throw new Error("Only layouts have children");
      if (node.action && node.kind !== "button") throw new Error("Only buttons have actions");
      stack.push(...(node.children ?? []));
    }
  } catch (error) {
    ctx.addIssue({
      code: "custom",
      message: error instanceof Error ? error.message : "Invalid view",
    });
  }
});
export const ExtensionSourceSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("https"),
      url: z.url().max(2048),
      digest: ExtensionDigestSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("git"),
      url: z.string().min(1).max(2048),
      commit: z.string().regex(/^[a-f0-9]{40}$/),
      file: z.string().min(1).max(256),
      digest: ExtensionDigestSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("oci"),
      registry: z.url().max(2048),
      repository: z.string().regex(/^[a-z0-9_./-]{1,200}$/),
      digest: ExtensionDigestSchema,
    })
    .strict(),
]);
export type ExtensionSource = z.infer<typeof ExtensionSourceSchema>;
export const ExtensionCatalogSchema = z
  .object({
    revision: z.string().min(1).max(128),
    packages: z
      .array(
        z
          .object({
            manifest: ExtensionManifestSchema,
            source: ExtensionSourceSchema,
          })
          .strict(),
      )
      .max(256),
  })
  .strict();
export const ExtensionRetainedVersionSchema = z
  .object({
    id: ExtensionIdSchema,
    version: ExtensionVersionSchema,
    digest: ExtensionDigestSchema,
    manifest: z.string().max(262144),
    path: z.string().max(4096),
  })
  .strict();
export type ExtensionRetainedVersion = z.infer<typeof ExtensionRetainedVersionSchema>;
export const ExtensionInstalledSchema = ExtensionRetainedVersionSchema.extend({
  revision: z.number().int().nonnegative(),
});
export type ExtensionInstalled = z.infer<typeof ExtensionInstalledSchema>;
export const ExtensionMarketListSchema = z
  .object({
    installed: z.array(ExtensionInstalledSchema).max(256),
    retained: z.record(z.string().max(256), z.array(ExtensionRetainedVersionSchema).max(32)),
  })
  .strict();
export type ExtensionMarketList = z.infer<typeof ExtensionMarketListSchema>;

export const BrowserCaptureSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
    url: z
      .url()
      .max(4096)
      .refine((v) => {
        const u = new URL(v);
        return ["https:", "http:"].includes(u.protocol) && !u.username && !u.password;
      }),
    title: z.string().max(2048),
    selection: z.string().max(32000),
    annotation: z.string().max(16000),
    screenshot: z
      .string()
      .max(2 * 1024 * 1024)
      .optional(),
    at: z.number().int().nonnegative(),
  })
  .strict();
export type BrowserCapture = z.infer<typeof BrowserCaptureSchema>;
export const BrowserSendSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
    draftIds: z
      .array(z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/))
      .min(1)
      .max(20)
      .refine((ids) => new Set(ids).size === ids.length),
    destination: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  })
  .strict();
// BEGIN GENERATED PERSONA WIRE
// Persona sdk/go/wire/schema, MIT (nwverse 2026). Regenerate with generate-persona-schema.mjs.
/* eslint-disable typescript/consistent-type-definitions, no-shadow, max-nested-callbacks, no-control-regex */
export type PersonaViewTone = "neutral" | "positive" | "caution" | "danger";
export type PersonaViewTextStyle = "body" | "secondary" | "caption" | "code" | "title" | "headline";
export type PersonaViewProgressStyle = "bar" | "ring";
export type PersonaViewFieldKind =
  | "text"
  | "secret"
  | "number"
  | "toggle"
  | "choice"
  | "date"
  | "time"
  | "datetime"
  | "multichoice"
  | "multiline";
export type PersonaViewChartKind = "bar" | "line" | "area" | "candlestick" | "donut" | "pie";
export type PersonaViewCandleRising = "green" | "red";
export type PersonaViewColor =
  | "red"
  | "orange"
  | "amber"
  | "yellow"
  | "green"
  | "teal"
  | "blue"
  | "indigo"
  | "purple"
  | "pink"
  | "gray";
export type PersonaViewButtonRole = "normal" | "destructive";
export type PersonaViewPlacement =
  | "plugin_page"
  | "launcher_section"
  | "nav_page"
  | "overview_card"
  | "machine_section"
  | "inbox_item"
  | "extension_page"
  | "widget"
  | "capsule_card";
export type PersonaViewSize =
  | "compact"
  | "full"
  | "small"
  | "medium"
  | "large"
  | "accessory_circular"
  | "accessory_rectangular"
  | "accessory_inline";
export type PersonaViewWidgetFamily =
  | "small"
  | "medium"
  | "large"
  | "accessory_circular"
  | "accessory_rectangular"
  | "accessory_inline";
export type PersonaViewPlatform = "ios" | "mac" | "android" | "web";
export type PersonaViewNavIcon =
  | "plugin"
  | "chart"
  | "gauge"
  | "list"
  | "bell"
  | "doc"
  | "calendar"
  | "money"
  | "extension"
  | "person"
  | "chat"
  | "mail"
  | "link"
  | "folder"
  | "star"
  | "check"
  | "warning"
  | "clock"
  | "tag"
  | "search"
  | "settings"
  | "branch"
  | "commit"
  | "code"
  | "pull_request"
  | "merge"
  | "file"
  | "home"
  | "sofa"
  | "light"
  | "power"
  | "fan"
  | "thermometer"
  | "droplet"
  | "lock"
  | "unlock"
  | "door"
  | "window"
  | "camera"
  | "video"
  | "play"
  | "pause"
  | "stop"
  | "speaker"
  | "music"
  | "tv"
  | "plug"
  | "battery"
  | "bolt"
  | "sun"
  | "moon"
  | "cloud"
  | "rain"
  | "snow"
  | "wind"
  | "leaf"
  | "car"
  | "location"
  | "robot"
  | "wifi"
  | "shield"
  | "trend_up"
  | "trend_down"
  | "wallet"
  | "bank"
  | "heart"
  | "plus"
  | "minus"
  | "trash"
  | "edit"
  | "refresh"
  | "share"
  | "info";
export type PersonaViewView = {
  title?: string;
  sections: Array<PersonaViewSection>;
  state?: string;
  refresh_after?: number;
  search?: PersonaViewSearch;
  filter?: PersonaViewFilter;
  tabs?: PersonaViewTabs;
  layout?: PersonaViewLayout;
  review?: PersonaViewReview;
  fallback?: string;
  pages?: Record<string, PersonaViewView>;
  model?: PersonaViewDataModel;
  display_mode?: PersonaViewViewDisplayMode;
  counts?: Array<PersonaViewViewCount>;
  entry_count?: number;
  needs_look?: boolean;
};
export type PersonaViewSection = {
  visible?: PersonaViewBindableBoolean;
  key?: string;
  title?: string;
  footer?: string;
  items: Array<PersonaViewComponent>;
  more?: PersonaViewMore;
  pane?: PersonaViewPane;
  span?: PersonaViewSectionSpan;
  icon?: PersonaViewNavIcon;
  icon_color?: PersonaViewColor;
  link?: PersonaViewSectionLink;
  columns?: number;
};
export type PersonaViewComponent =
  | PersonaViewTextComponent
  | PersonaViewMetricComponent
  | PersonaViewProgressComponent
  | PersonaViewRowComponent
  | PersonaViewButtonComponent
  | PersonaViewLinkComponent
  | PersonaViewFieldComponent
  | PersonaViewDividerComponent
  | PersonaViewChartComponent
  | PersonaViewStatGridComponent
  | PersonaViewSegmentedComponent
  | PersonaViewMarkdownComponent
  | PersonaViewTableComponent
  | PersonaViewEmptyComponent
  | PersonaViewLoadingComponent
  | PersonaViewHtmlComponent
  | PersonaViewHeaderComponent
  | PersonaViewBreadcrumbComponent
  | PersonaViewFileTreeComponent
  | PersonaViewCodeComponent
  | PersonaViewDiffComponent
  | PersonaViewCommentThreadComponent
  | PersonaViewComposerComponent
  | PersonaViewImageComponent
  | PersonaViewGridComponent
  | PersonaViewCarouselComponent
  | PersonaViewGraphComponent
  | PersonaViewSceneComponent
  | PersonaViewMapComponent
  | PersonaViewCellStripComponent
  | PersonaViewMatrixGridComponent
  | PersonaViewDiagramComponent
  | PersonaViewFormulaComponent
  | PersonaViewControlBarComponent;
export type PersonaViewTextComponent = {
  type: "text";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  text: PersonaViewBindableString;
  style?: PersonaViewTextStyle;
};
export type PersonaViewMetricComponent = {
  type: "metric";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  label: PersonaViewBindableString;
  value: PersonaViewBindableString;
  detail?: PersonaViewBindableString;
  tone?: PersonaViewBindableTone;
  icon?: PersonaViewNavIcon;
  icon_color?: PersonaViewBindableColor;
  spark?: PersonaViewSpark;
};
export type PersonaViewProgressComponent = {
  type: "progress";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  label: PersonaViewBindableString;
  ratio: PersonaViewBindableNumber;
  style?: PersonaViewProgressStyle;
  detail?: PersonaViewBindableString;
  tone?: PersonaViewBindableTone;
};
export type PersonaViewRowComponent = {
  type: "row";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  title: PersonaViewBindableString;
  subtitle?: PersonaViewBindableString;
  value?: PersonaViewBindableString;
  badge?: PersonaViewBadge;
  action?: PersonaViewAction;
  icon?: PersonaViewNavIcon;
  avatar?: PersonaViewAvatar;
  thumbnail?: PersonaViewThumbnail;
  icon_color?: PersonaViewColor;
  control?: PersonaViewRowControl;
  actions?: Array<PersonaViewRowAction>;
  spark?: PersonaViewSpark;
};
export type PersonaViewButtonComponent = {
  type: "button";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  title: string;
  action: PersonaViewAction;
  role?: PersonaViewButtonRole;
};
export type PersonaViewLinkComponent = {
  type: "link";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  title: string;
  url: string;
};
export type PersonaViewFieldComponent = {
  type: "field";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  name: string;
  label: string;
  kind: PersonaViewFieldKind;
  value?: string;
  choices?: Array<PersonaViewChoice>;
  placeholder?: string;
  earliest?: string;
  latest?: string;
  detail?: string;
};
export type PersonaViewDividerComponent = {
  type: "divider";
  visible?: PersonaViewBindableBoolean;
  key?: string;
};
export type PersonaViewChartComponent = {
  type: "chart";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  kind: PersonaViewChartKind;
  series: Array<PersonaViewChartSeries>;
  title?: string;
  unit?: string;
  stacked?: boolean;
  detail?: string;
  center?: string;
  rising?: PersonaViewCandleRising;
};
export type PersonaViewStatGridComponent = {
  type: "stat_grid";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  stats: Array<PersonaViewStat>;
};
export type PersonaViewSegmentedComponent = {
  type: "segmented";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  name: string;
  choices: Array<PersonaViewChoice>;
  value: string;
  action: PersonaViewAction;
};
export type PersonaViewMarkdownComponent = {
  type: "markdown";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  text: string;
};
export type PersonaViewTableComponent = {
  type: "table";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  columns: Array<PersonaViewTableColumn>;
  rows: Array<Array<string>>;
  caption?: string;
  sortable?: boolean;
  cell_styles?: Array<PersonaViewTableCellStyle>;
};
export type PersonaViewTableCellStyle = {
  row: number;
  col: number;
  tone?: PersonaViewTone;
  badge?: PersonaViewBadge;
};
export type PersonaViewEmptyComponent = {
  type: "empty";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  title: string;
  detail?: string;
  icon?: PersonaViewNavIcon;
  button?: PersonaViewEmptyButton;
  icon_color?: PersonaViewColor;
};
export type PersonaViewLoadingComponent = {
  type: "loading";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  title?: string;
};
export type PersonaViewHtmlComponent = {
  type: "html";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  html: string;
  height?: number;
  title?: string;
};
export type PersonaViewHeaderComponent = {
  type: "header";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  title: string;
  subtitle?: string;
  badges?: Array<PersonaViewBadge>;
  facts?: Array<PersonaViewFact>;
  avatar?: PersonaViewAvatar;
};
export type PersonaViewBreadcrumbComponent = {
  type: "breadcrumb";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  crumbs: Array<PersonaViewCrumb>;
};
export type PersonaViewFileTreeComponent = {
  type: "file_tree";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  entries: Array<PersonaViewTreeEntry>;
  selected?: string;
  action?: PersonaViewAction;
  expand?: PersonaViewAction;
};
export type PersonaViewCodeComponent = {
  type: "code";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  path?: string;
  language?: string;
  text: string;
  start_line?: number;
  highlight?: PersonaViewLineRange;
  truncated?: boolean;
  load?: PersonaViewAction;
  line_url?: string;
  navigate?: PersonaViewAction;
};
export type PersonaViewDiffComponent = {
  type: "diff";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  path: string;
  old_path?: string;
  status?: PersonaViewFileStatus;
  language?: string;
  additions?: number;
  deletions?: number;
  binary?: boolean;
  collapsed?: boolean;
  hunks?: Array<PersonaViewHunk>;
  threads?: Array<PersonaViewThread>;
  load?: PersonaViewAction;
  expand?: PersonaViewAction;
  comment?: PersonaViewAction;
  context?: PersonaViewAction;
  viewed?: boolean;
  mark_viewed?: PersonaViewAction;
  revision?: string;
  generated?: boolean;
  similarity?: number;
  draft?: PersonaViewAction;
  suggestions?: boolean;
};
export type PersonaViewCommentThreadComponent = {
  type: "comment_thread";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  title?: string;
  comments: Array<PersonaViewComment>;
  resolved?: boolean;
  reply?: PersonaViewAction;
};
export type PersonaViewComposerComponent = {
  type: "composer";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  name: string;
  placeholder?: string;
  value?: string;
  buttons: Array<PersonaViewComposerButton>;
};
export type PersonaViewImageComponent = {
  type: "image";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  src: PersonaViewImageSource;
  alt: string;
  caption?: string;
  aspect?: PersonaViewImageAspect;
  fit?: PersonaViewImageFit;
  no_zoom?: boolean;
};
export type PersonaViewGridComponent = {
  type: "grid";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  tiles: Array<PersonaViewTile>;
  max_columns?: number;
};
export type PersonaViewCarouselComponent = {
  type: "carousel";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  title?: string;
  tiles: Array<PersonaViewTile>;
  width?: PersonaViewTileWidth;
};
export type PersonaViewGraphComponent = {
  type: "graph";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  nodes: Array<PersonaViewGraphNode>;
  edges?: Array<PersonaViewGraphEdge>;
  steps?: Array<PersonaViewGraphStep>;
  layout?: PersonaViewGraphLayout;
  direction?: PersonaViewGraphDirection;
  selected?: string;
  folded?: Array<string>;
};
export type PersonaViewGraphNode = {
  id: string;
  title: string;
  subtitle?: string;
  badge?: PersonaViewBadge;
  tone?: PersonaViewTone;
  color?: PersonaViewColor;
  icon?: PersonaViewNavIcon;
  progress?: number;
  group?: string;
  action?: PersonaViewAction;
  started_at?: number;
  ended_at?: number;
  facts?: Array<PersonaViewFact>;
  detail?: string;
  links?: Array<PersonaViewGraphNodeLink>;
};
export type PersonaViewGraphNodeLink = { title: string; url: string };
export type PersonaViewGraphEdge = {
  from: string;
  to: string;
  label?: string;
  tone?: PersonaViewTone;
};
export type PersonaViewGraphStepEdge = { from: string; to: string };
export type PersonaViewGraphStep = {
  title: string;
  detail?: string;
  nodes?: Array<string>;
  edges?: Array<PersonaViewGraphStepEdge>;
};
export type PersonaViewGraphLayout = "tree" | "layered";
export type PersonaViewGraphDirection = "right" | "down";
export type PersonaViewSceneComponent = {
  type: "scene";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  alt: string;
  caption?: string;
  poster?: PersonaViewImageSource;
  camera?: PersonaViewSceneCamera;
  shapes: Array<PersonaViewSceneShape>;
  labels?: Array<PersonaViewSceneLabel>;
  pins?: Array<PersonaViewScenePin>;
};
export type PersonaViewSceneCamera = { yaw?: number; pitch?: number; zoom?: number };
export type PersonaViewSceneShape =
  | PersonaViewSceneBox
  | PersonaViewSceneCylinder
  | PersonaViewScenePrism;
export type PersonaViewSceneBox = {
  kind: "box";
  center: Array<number>;
  size: Array<number>;
  yaw?: number;
  round?: number;
  bottom: number;
  top: number;
  color?: PersonaViewSceneColor;
  material?: PersonaViewSceneMaterial;
  wall?: boolean;
};
export type PersonaViewSceneCylinder = {
  kind: "cylinder";
  center: Array<number>;
  radius: number;
  bottom: number;
  top: number;
  color?: PersonaViewSceneColor;
  material?: PersonaViewSceneMaterial;
};
export type PersonaViewScenePrism = {
  kind: "prism";
  points: Array<Array<number>>;
  bottom: number;
  top: number;
  color?: PersonaViewSceneColor;
  material?: PersonaViewSceneMaterial;
};
export type PersonaViewSceneColor = string;
export type PersonaViewSceneMaterial = "matte" | "glass" | "metal" | "screen" | "tile" | "wood";
export type PersonaViewSceneLabel = { text: string; at: Array<number>; height?: number };
export type PersonaViewScenePin = {
  id: string;
  at: Array<number>;
  height?: number;
  label: string;
  state?: string;
  icon?: PersonaViewNavIcon;
  tone?: PersonaViewTone;
  color?: PersonaViewColor;
  light?: PersonaViewSceneLight;
  action?: PersonaViewAction;
};
export type PersonaViewSceneLight = { on?: boolean; warmth?: PersonaViewSceneWarmth };
export type PersonaViewSceneWarmth = "warm" | "cool";
export type PersonaViewMapComponent = {
  type: "map";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  title?: string;
  alt: string;
  caption?: string;
  aspect?: PersonaViewImageAspect;
  viewport?: PersonaViewMapViewport;
  markers?: Array<PersonaViewMapMarker>;
  routes?: Array<PersonaViewMapRoute>;
  links?: Array<PersonaViewMapLink>;
  static?: boolean;
  show_list?: boolean;
};
export type PersonaViewMapTravelMode = "driving" | "walking" | "transit" | "cycling";
export type PersonaViewMapMarkerKind = "origin" | "destination" | "waypoint" | "pin" | "user";
export type PersonaViewMapCoordinate = { lat: number; lon: number };
export type PersonaViewMapViewport = {
  center: PersonaViewMapCoordinate;
  span_lat?: number;
  span_lon?: number;
};
export type PersonaViewMapMarker = {
  id: string;
  lat: number;
  lon: number;
  kind?: PersonaViewMapMarkerKind;
  label: string;
  subtitle?: string;
  detail?: string;
  icon?: PersonaViewNavIcon;
  tone?: PersonaViewTone;
  color?: PersonaViewColor;
  action?: PersonaViewAction;
};
export type PersonaViewMapRoute = {
  id: string;
  label?: string;
  mode?: PersonaViewMapTravelMode;
  distance_meters?: number;
  duration_seconds?: number;
  summary?: string;
  selected?: boolean;
  tone?: PersonaViewTone;
  color?: PersonaViewColor;
  points: Array<PersonaViewMapCoordinate>;
};
export type PersonaViewMapLink = { title: string; url: string };
export type PersonaViewImageSource = {
  url?: string;
  ref?: string;
  path?: string;
  width?: number;
  height?: number;
};
export type PersonaViewImageAspect = "square" | "landscape" | "wide" | "portrait" | "auto";
export type PersonaViewImageFit = "fill" | "fit";
export type PersonaViewRowControlKind = "switch" | "slider" | "stepper";
export type PersonaViewRowControl = {
  kind: PersonaViewRowControlKind;
  name: string;
  on?: boolean;
  value?: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  display?: string;
  disabled?: boolean;
  action: PersonaViewAction;
};
export type PersonaViewRowAction = {
  title: string;
  icon?: PersonaViewNavIcon;
  role?: PersonaViewButtonRole;
  swipe?: boolean;
  action: PersonaViewAction;
};
export type PersonaViewSpark = {
  values: Array<number>;
  color?: PersonaViewColor;
  tone?: PersonaViewTone;
  fill?: boolean;
};
export type PersonaViewTileWidth = "narrow" | "regular" | "wide";
export type PersonaViewTile = {
  key?: string;
  title: string;
  subtitle?: string;
  value?: string;
  icon?: PersonaViewNavIcon;
  image?: PersonaViewImageSource;
  color?: PersonaViewColor;
  badge?: PersonaViewBadge;
  active?: boolean;
  spark?: PersonaViewSpark;
  control?: PersonaViewRowControl;
  actions?: Array<PersonaViewRowAction>;
  action?: PersonaViewAction;
  gauge?: PersonaViewGauge;
};
export type PersonaViewGauge = { ratio: number; unit?: string; color?: PersonaViewColor };
export type PersonaViewLayout = "stack" | "split" | "columns";
export type PersonaViewPane = "main" | "side";
export type PersonaViewSectionSpan = "full";
export type PersonaViewSectionLink = { title: string; action: PersonaViewAction };
export type PersonaViewFileStatus = "added" | "modified" | "deleted" | "renamed";
export type PersonaViewDiffSide = "old" | "new";
export type PersonaViewTabs = {
  name: string;
  value: string;
  items: Array<PersonaViewTab>;
  action: PersonaViewAction;
};
export type PersonaViewTab = { value: string; title?: string; badge?: string };
export type PersonaViewFact = { label?: string; value: string; icon?: PersonaViewNavIcon };
export type PersonaViewCrumb = { title: string; action?: PersonaViewAction };
export type PersonaViewTreeEntry = {
  path: string;
  kind?: PersonaViewTreeEntryKind;
  status?: PersonaViewFileStatus;
  additions?: number;
  deletions?: number;
  comments?: number;
  badge?: PersonaViewBadge;
  viewed?: boolean;
  generated?: boolean;
};
export type PersonaViewTreeEntryKind = "file" | "dir";
export type PersonaViewLineRange = { start: number; end: number };
export type PersonaViewHunk = {
  header?: string;
  old_start: number;
  new_start: number;
  lines: Array<string>;
};
export type PersonaViewThread = {
  id?: string;
  side: PersonaViewDiffSide;
  line: number;
  start_line?: number;
  resolved?: boolean;
  outdated?: boolean;
  comments: Array<PersonaViewComment>;
  reply?: PersonaViewAction;
  pending?: boolean;
  resolve?: PersonaViewAction;
};
export type PersonaViewComment = {
  id?: string;
  author: string;
  avatar?: PersonaViewAvatar;
  at?: string;
  body?: string;
  badge?: PersonaViewBadge;
  event?: boolean;
};
export type PersonaViewComposerButton = {
  title: string;
  action: PersonaViewAction;
  tone?: PersonaViewTone;
};
export type PersonaViewAssistantView = {
  id: string;
  conversation: string;
  version: number;
  view: PersonaViewView;
  created_at: string;
  updated_at: string;
  sensitivity?: PersonaViewViewSensitivity;
  pin?: PersonaViewAssistantViewPin;
};
export type PersonaViewAssistantViewPin = "top";
export type PersonaViewViewAction = {
  key: string;
  action: string;
  page?: string;
  values?: Record<string, string>;
  client_msg_id: string;
  status: PersonaViewViewActionStatus;
  revision?: number;
  error?: string;
  updated_at?: string;
  at: string;
  kind?: PersonaViewViewActionKind;
  version?: number;
  text?: string;
};
export type PersonaViewViewActionStatus = "pending" | "sent" | "failed";
export type PersonaViewViewActionKind = "action" | "html";
export type PersonaViewViewActionInput = {
  action: string;
  page?: string;
  values?: Record<string, string>;
  client_msg_id: string;
  confirmed?: boolean;
  expected_version?: number;
};
export type PersonaViewAssistantHTMLActionKind = "reply" | "open";
export type PersonaViewAssistantHTMLActionInput = {
  kind: PersonaViewAssistantHTMLActionKind;
  component_key: string;
  page?: string;
  expected_version: number;
  text?: string;
  url?: string;
  client_msg_id: string;
  confirmed: true;
};
export type PersonaViewAssistantHTMLOpenResult = { open: string; version: number };
export type PersonaViewViewChangedError = {
  error: string;
  code: "view_changed";
  version: number;
  view?: PersonaViewAssistantView;
};
export type PersonaViewAction = {
  id: string;
  confirm?: string;
  submit?: boolean;
  reply?: string;
  open?: string;
  pop?: boolean;
  push?: PersonaViewPush;
  set?: PersonaViewSetActionTarget;
  values?: Record<string, PersonaViewBindableString>;
};
export type PersonaViewPush = { ui?: string; page?: string; state?: string; title?: string };
export type PersonaViewSearch = { placeholder?: string; value?: string; action: PersonaViewAction };
export type PersonaViewFilter = {
  name: string;
  title?: string;
  choices: Array<PersonaViewChoice>;
  value: string;
  action: PersonaViewAction;
};
export type PersonaViewMore = { title?: string; action: PersonaViewAction };
export type PersonaViewAvatar = { url?: string; text?: string; ref?: string; path?: string };
export type PersonaViewThumbnail = {
  url?: string;
  aspect?: PersonaViewThumbnailAspect;
  ref?: string;
  path?: string;
};
export type PersonaViewThumbnailAspect = "square" | "wide";
export type PersonaViewTableAlign = "start" | "end";
export type PersonaViewTableColumn = { title: string; align?: PersonaViewTableAlign };
export type PersonaViewEmptyButton = { title: string; action: PersonaViewAction };
export type PersonaViewViewCount = { label: string; count: number; color?: PersonaViewColor };
export type PersonaViewBadge = {
  text: PersonaViewBindableString;
  tone?: PersonaViewBindableTone;
  color?: PersonaViewBindableColor;
};
export type PersonaViewChoice = { value: string; title?: string };
export type PersonaViewChartSeries = {
  name?: string;
  tone?: PersonaViewTone;
  points: Array<PersonaViewChartPoint>;
  color?: PersonaViewColor;
};
export type PersonaViewChartPoint = {
  label: string;
  value: number;
  display?: string;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  volume?: number;
};
export type PersonaViewStat = {
  label: PersonaViewBindableString;
  value: PersonaViewBindableString;
  detail?: PersonaViewBindableString;
  tone?: PersonaViewBindableTone;
  spark?: PersonaViewSpark;
};
export type PersonaViewActionResult = {
  view?: PersonaViewView;
  toast?: string;
  open_url?: string;
  push?: PersonaViewPush;
  pop?: boolean;
  lines?: PersonaViewFileLines;
  items?: Array<PersonaViewComponent>;
};
export type PersonaViewFileLines = {
  path: string;
  side?: PersonaViewDiffSide;
  start: number;
  lines: Array<string>;
  total?: number;
};
export type PersonaViewReview = {
  count: number;
  name: string;
  placeholder?: string;
  buttons: Array<PersonaViewComposerButton>;
  discard?: PersonaViewAction;
};
export type PersonaViewPersonaCardKind = "stat" | "stacked_bar" | "line" | "bar" | "ring";
export type PersonaViewPersonaCard = {
  type: PersonaViewPersonaCardKind;
  title?: string;
  subtitle?: string;
  value?: number;
  unit?: string;
  note?: string;
  total?: PersonaViewCardAmount;
  segments?: Array<PersonaViewCardPart>;
  rest?: PersonaViewCardPart;
  points?: Array<PersonaViewCardPart>;
};
export type PersonaViewCardAmount = { value: number; unit?: string };
export type PersonaViewCardPart = { label: string; value: number; note?: string };
export type PersonaViewViewDisplayMode = "inline" | "side_panel" | "fullscreen";
export type PersonaViewViewSensitivity = "sensitive" | "non_sensitive";
export type PersonaViewDataModel = Record<string, unknown>;
export type PersonaViewExprOp =
  | "add"
  | "sub"
  | "mul"
  | "div"
  | "mod"
  | "round"
  | "clamp"
  | "min"
  | "max"
  | "eq"
  | "ne"
  | "lt"
  | "lte"
  | "gt"
  | "gte"
  | "and"
  | "or"
  | "not"
  | "if"
  | "fmt"
  | "concat"
  | "fixed"
  | "percent"
  | "get"
  | "len"
  | "map"
  | "index"
  | "lookup";
export type PersonaViewExprArg = unknown;
export type PersonaViewExprCall = { $expr: Array<PersonaViewExprArg> };
export type PersonaViewExprNode = PersonaViewExprCall | string | number | boolean | null;
export type PersonaViewBindableString = string | PersonaViewExprCall;
export type PersonaViewBindableNumber = number | PersonaViewExprCall;
export type PersonaViewBindableBoolean = boolean | PersonaViewExprCall;
export type PersonaViewBindableTone = PersonaViewTone | PersonaViewExprCall;
export type PersonaViewBindableColor = PersonaViewColor | PersonaViewExprCall;
export type PersonaViewSetActionTarget = Record<string, PersonaViewExprNode>;
export type PersonaViewCellID = string;
export type PersonaViewCellItem = {
  id?: PersonaViewCellID;
  label: PersonaViewBindableString;
  value?: PersonaViewBindableString;
  tone?: PersonaViewBindableTone;
  color?: PersonaViewBindableColor;
  active?: PersonaViewBindableBoolean;
  width_ratio?: PersonaViewBindableNumber;
};
export type PersonaViewCellStripComponent = {
  type: "cell_strip";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  title?: PersonaViewBindableString;
  caption?: PersonaViewBindableString;
  cells: Array<PersonaViewCellItem>;
};
export type PersonaViewMatrixGridComponent = {
  type: "matrix_grid";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  title?: PersonaViewBindableString;
  columns: number;
  row_labels?: Array<PersonaViewBindableString>;
  col_labels?: Array<PersonaViewBindableString>;
  cells: Array<PersonaViewCellItem>;
};
export type PersonaViewDiagramNodeKind = "rect" | "circle" | "line" | "path" | "text" | "group";
export type PersonaViewDiagramTextAnchor = "start" | "middle" | "end";
export type PersonaViewDiagramNode = {
  kind: PersonaViewDiagramNodeKind;
  x?: PersonaViewBindableNumber;
  y?: PersonaViewBindableNumber;
  x2?: PersonaViewBindableNumber;
  y2?: PersonaViewBindableNumber;
  w?: PersonaViewBindableNumber;
  h?: PersonaViewBindableNumber;
  r?: PersonaViewBindableNumber;
  rx?: PersonaViewBindableNumber;
  d?: string;
  text?: PersonaViewBindableString;
  text_anchor?: PersonaViewDiagramTextAnchor;
  fill_tone?: PersonaViewBindableTone;
  fill_color?: PersonaViewBindableColor;
  stroke_tone?: PersonaViewBindableTone;
  stroke_color?: PersonaViewBindableColor;
  stroke_width?: PersonaViewBindableNumber;
  opacity?: PersonaViewBindableNumber;
  children?: Array<PersonaViewDiagramNode>;
};
export type PersonaViewDiagramComponent = {
  type: "diagram";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  alt: string;
  view_box: Array<number>;
  aspect?: PersonaViewImageAspect;
  nodes: Array<PersonaViewDiagramNode>;
};
export type PersonaViewFormulaTermKind = "symbol" | "op" | "value" | "fraction" | "group";
export type PersonaViewFormulaTerm = {
  kind: PersonaViewFormulaTermKind;
  text?: PersonaViewBindableString;
  sub?: PersonaViewBindableString;
  sup?: PersonaViewBindableString;
  tone?: PersonaViewBindableTone;
  color?: PersonaViewBindableColor;
  num?: Array<PersonaViewFormulaTerm>;
  den?: Array<PersonaViewFormulaTerm>;
  children?: Array<PersonaViewFormulaTerm>;
};
export type PersonaViewFormulaComponent = {
  type: "formula";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  title?: PersonaViewBindableString;
  terms: Array<PersonaViewFormulaTerm>;
  caption?: PersonaViewBindableString;
};
export type PersonaViewControlBarKind = "pills" | "slider";
export type PersonaViewControlBarValue = string | number | boolean;
export type PersonaViewControlBarOption = { label: string; value: PersonaViewControlBarValue };
export type PersonaViewControlBarComponent = {
  type: "control_bar";
  visible?: PersonaViewBindableBoolean;
  key?: string;
  kind: PersonaViewControlBarKind;
  label?: string;
  bind: string;
  options?: Array<PersonaViewControlBarOption>;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
};
export type PersonaManifestID = string;
export type PersonaManifestHost = string;
export type PersonaManifestExactHost = string;
export type PersonaManifestNetworkEntry = string;
export type PersonaManifestActivationEvent = "on_startup" | "on_call" | "on_http";
export type PersonaManifestVersionRange = string;
export type PersonaManifestManifest = {
  manifest_version: 1;
  id: PersonaManifestID;
  name: string;
  version: string;
  description?: string;
  publisher?: string;
  homepage?: string;
  icon?: "assets/icon.png";
  categories?: Array<string>;
  tags?: Array<string>;
  clients?: Array<PersonaViewPlatform>;
  engines?: PersonaManifestEngines;
  runtime?: PersonaManifestRuntime;
  node?: PersonaManifestNodeRuntime;
  activation_events?: Array<PersonaManifestActivationEvent>;
  contributes?: PersonaManifestContributes;
  off_by_default?: Array<string>;
  depends?: Array<PersonaManifestDependency>;
  exports?: PersonaManifestExports;
  extension_pack?: Array<PersonaManifestPackMember>;
  configuration?: unknown;
  secrets?: Array<PersonaManifestSecretSpec>;
  setup_guide?: PersonaManifestSetupGuideSpec;
  settings_check?: boolean;
  permissions?: PersonaManifestPermissions;
  tools?: Array<PersonaManifestToolSpec>;
  auth?: PersonaManifestAuthSpec;
  host_integrations?: Array<PersonaManifestHostIntegrationSpec>;
  upgrade?: PersonaManifestUpgradeSpec;
};
export type PersonaManifestHostIntegrationSpec = {
  id: "lark-cli";
  version: PersonaManifestVersionRange;
};
export type PersonaManifestToolSpec = {
  name: string;
  title?: string;
  version: string;
  requires?: Array<string>;
  check?: PersonaManifestToolCheck;
  archive?: Record<string, PersonaManifestToolArchive>;
  npm?: PersonaManifestToolNPM;
};
export type PersonaManifestToolCheck = { args?: Array<string>; min_version?: string };
export type PersonaManifestToolArchive = {
  url: string;
  sha256: string;
  path?: string;
  mirrors?: Array<string>;
};
export type PersonaManifestToolNPM = {
  package: string;
  version: string;
  integrity: string;
  registry?: string;
  bin?: string;
};
export type PersonaManifestAuthMode = "steps" | "loopback_oauth";
export type PersonaManifestAuthSpec = {
  title: string;
  description?: string;
  page?: string;
  flows?: Array<PersonaManifestAuthMode>;
};
export type PersonaManifestUpgradeSpec = {
  backup?: "auto" | "required";
  prepare?: boolean;
  health_check?: boolean;
};
export type PersonaManifestDependency = {
  id: PersonaManifestID;
  version?: PersonaManifestVersionRange;
};
export type PersonaManifestExports = { extension_points: Array<PersonaManifestExportedPoint> };
export type PersonaManifestExportedPoint = {
  id: string;
  version: number;
  description?: string;
  schema?: unknown;
};
export type PersonaManifestPackMember = {
  id: PersonaManifestID;
  market?: string;
  version?: PersonaManifestVersionRange;
};
export type PersonaManifestEngines = {
  persona?: string;
  extension_protocol?: 1;
  plugin_protocol?: 1;
};
export type PersonaManifestRuntime = {
  mode?: "process" | "deno";
  source?: PersonaManifestSourceRuntime;
  command?: PersonaManifestCommand;
  args?: Array<string>;
  env?: Record<string, string>;
  rpc?: "stdio" | "none";
  http?: boolean;
  resources?: PersonaManifestResources;
};
export type PersonaManifestPackagePath = string;
export type PersonaManifestEnvName = string;
export type PersonaManifestSourceRuntime = { entry: string; bundle: string; sha256: string };
export type PersonaManifestResources = { memory_mb?: number; cpu_percent?: number };
export type PersonaManifestCommand = string | Record<string, string>;
export type PersonaManifestNodeRuntime = {
  command: PersonaManifestCommand;
  args?: Array<string>;
  env?: Record<string, string>;
  machines: string;
  rpc?: "stdio" | "none";
  http?: boolean;
  keep_running?: "lease" | "always";
  secrets?: Array<string>;
  permissions?: PersonaManifestNodePermissions;
};
export type PersonaManifestNodePermissions = {
  network?: Array<PersonaManifestHost>;
  files?: boolean;
  macos_privacy?: boolean;
};
export type PersonaManifestSecretSpec = {
  name: string;
  title: string;
  description?: string;
  section?: "" | "connection" | "channel" | "inbox" | "advanced";
  required?: boolean;
  hint?: "last4";
};
export type PersonaManifestSetupGuideSpec = {
  title: string;
  summary?: string;
  steps: Array<PersonaManifestSetupGuideStep>;
};
export type PersonaManifestSetupGuideStep = {
  title: string;
  description?: string;
  url?: string;
  link_label?: string;
};
export type PersonaManifestPermissions = {
  browser?: PersonaManifestBrowserPermission;
  network?: Array<PersonaManifestNetworkEntry>;
  hub_api?: boolean;
  hub?: Array<string>;
  launcher_keys?: boolean;
  gh_login?: boolean;
  usage_gateways?: boolean;
  agent_runtimes?: boolean;
  routine_facts?: boolean;
  meeting_audio?: boolean;
  error_reports?: boolean;
  storage?: PersonaManifestStoragePermission;
  auth_relay?: boolean;
};
export type PersonaManifestBrowserPermission = { sites: Array<string> };
export type PersonaManifestStoragePermission = {
  keys?: Array<string>;
  patterns?: Array<string>;
  queues?: boolean;
  blobs?: boolean;
};
export type PersonaManifestContributes = {
  connectors?: Array<PersonaManifestConnectorItem>;
  voice?: Array<PersonaManifestNamedItem>;
  transcription?: Array<PersonaManifestNamedItem>;
  meeting_audio?: Array<PersonaManifestMeetingAudioItem>;
  speech?: Array<PersonaManifestNamedItem>;
  computer?: Array<PersonaManifestNamedItem>;
  browser?: Array<PersonaManifestNamedItem>;
  iphone?: Array<PersonaManifestNamedItem>;
  quota?: Array<PersonaManifestQuotaItem>;
  usage?: Array<PersonaManifestUsageItem>;
  providers?: Array<PersonaManifestProviderItem>;
  model_channels?: Array<PersonaManifestModelChannelItem>;
  api?: Array<PersonaManifestAPIItem>;
  assistant?: Array<PersonaManifestAssistantItem>;
  mcp_servers?: Array<PersonaManifestMCPServerItem>;
  mcp_tools?: Array<PersonaManifestMCPToolItem>;
  prompt_sections?: Array<PersonaManifestPromptSectionItem>;
  ui?: Array<PersonaManifestUIItem>;
  track_kinds?: Array<PersonaManifestTrackKindItem>;
  agent_sources?: Array<PersonaManifestAgentSourceItem>;
  channel?: Array<PersonaManifestChannelItem>;
  events?: Array<PersonaManifestEventsItem>;
  shortcuts?: Array<PersonaManifestShortcutItem>;
  skills?: Array<PersonaManifestSkillItem>;
  prompts?: Array<PersonaManifestPromptItem>;
  themes?: Array<PersonaManifestThemeItem>;
  looks?: Array<PersonaManifestLookItem>;
  triage_templates?: Array<PersonaManifestTriageTemplateItem>;
  agent_filters?: Array<PersonaManifestAgentFilterItem>;
  tunnels?: Array<PersonaManifestTunnelItem>;
  routine_facts?: Array<PersonaManifestRoutineFactsItem>;
  schedules?: Array<PersonaManifestScheduleItem>;
  notification_categories?: Array<PersonaManifestNotificationCategoryItem>;
  inbox_scopes?: Array<PersonaManifestInboxScopeItem>;
  error_reports?: Array<PersonaManifestErrorReportsItem>;
  auth_relay?: Array<PersonaManifestAuthRelayItem>;
  secret_providers?: Array<PersonaManifestSecretProviderItem>;
  repository_providers?: Array<PersonaManifestRepositoryProviderItem>;
  text_lookup?: Array<PersonaManifestTextLookupItem>;
  memory_sources?: Array<PersonaManifestMemorySourceItem>;
  disk_offload?: Array<PersonaManifestDiskOffloadItem>;
  web_shells?: Array<PersonaManifestWebShellItem>;
  web_surfaces?: Array<PersonaManifestWebSurfaceItem>;
  cloud_hosts?: Array<PersonaManifestCloudHostItem>;
  code_intelligence?: Array<PersonaManifestCodeIntelligenceItem>;
  messaging?: Array<PersonaMessagingMessagingItem>;
} & Record<string, unknown>;
export type PersonaManifestSkillItem = {
  id: PersonaManifestID;
  title?: string;
  dir: string;
  source?: PersonaManifestContentSource;
  programs?: Record<string, Record<string, PersonaManifestPackagePath>>;
  agents?: boolean;
};
export type PersonaManifestSkillProgramName = string;
export type PersonaManifestWebShellID = string;
export type PersonaManifestWebShellItem = {
  id: PersonaManifestWebShellID;
  name: string;
  description?: string;
  dir: string;
};
export type PersonaManifestWebSurfaceID = string;
export type PersonaManifestWebSurfaceItem = {
  id: PersonaManifestWebSurfaceID;
  name: string;
  description?: string;
  dir: string;
};
export type PersonaManifestContentSource = "package" | "data";
export type PersonaManifestPromptKind =
  | "instructions"
  | "quick"
  | "project_context"
  | "inbox_context";
export type PersonaManifestPromptItem = {
  id: PersonaManifestID;
  kind: PersonaManifestPromptKind;
  source?: PersonaManifestContentSource;
  file?: string;
  dir?: string;
  never_quote?: string;
  title?: string;
  text?: string;
};
export type PersonaManifestThemeColors = {
  accent: PersonaManifestHexColor;
  positive?: PersonaManifestHexColor;
  caution?: PersonaManifestHexColor;
  danger?: PersonaManifestHexColor;
  ai?: PersonaManifestHexColor;
};
export type PersonaManifestHexColor = string;
export type PersonaManifestThemeItem = {
  id: PersonaManifestID;
  name: string;
  light: PersonaManifestThemeColors;
  dark: PersonaManifestThemeColors;
  tokens?: PersonaManifestThemeTokens;
};
export type PersonaManifestThemeTokens = {
  colors?: PersonaManifestThemeTokenColors;
  radii?: PersonaManifestThemeTokenRadii;
  shadow?: PersonaManifestThemeShadow;
  border_strength?: PersonaManifestThemeBorderStrength;
  density?: PersonaManifestThemeDensity;
  typography?: PersonaManifestThemeTypography;
  bubble_style?: PersonaManifestThemeBubbleStyle;
};
export type PersonaManifestThemeTokenColors = {
  light: PersonaManifestThemeTokenPalette;
  dark: PersonaManifestThemeTokenPalette;
};
export type PersonaManifestThemeTokenPalette = {
  content: PersonaManifestThemeTextSurface;
  bubble?: PersonaManifestThemeTextSurface;
};
export type PersonaManifestThemeTextSurface = {
  surface: PersonaManifestHexColor;
  text: PersonaManifestHexColor;
  muted_text?: PersonaManifestHexColor;
};
export type PersonaManifestThemeTokenRadii = { panel: number; bubble: number };
export type PersonaManifestThemeShadow = "none" | "subtle" | "raised";
export type PersonaManifestThemeBorderStrength = "subtle" | "standard" | "strong";
export type PersonaManifestThemeDensity = "compact" | "comfortable" | "spacious";
export type PersonaManifestThemeTypography = "system" | "sans" | "serif";
export type PersonaManifestThemeBubbleStyle = "filled" | "outlined" | "plain";
export type PersonaManifestLookID = string;
export type PersonaManifestBuiltinLook = "persona";
export type PersonaManifestLookTexts = Record<string, string>;
export type PersonaManifestLookAvatarDark = { sizes?: Record<string, string>; svg?: string };
export type PersonaManifestLookAvatar = {
  sizes: Record<string, string>;
  svg?: string;
  safe?: number;
  dark?: PersonaManifestLookAvatarDark;
};
export type PersonaManifestLookPalette = {
  primary?: PersonaManifestHexColor;
  secondary?: PersonaManifestHexColor;
  accent?: PersonaManifestHexColor;
  bubble?: PersonaManifestHexColor;
  bubble_text?: PersonaManifestHexColor;
};
export type PersonaManifestLookColors = {
  light?: PersonaManifestLookPalette;
  dark?: PersonaManifestLookPalette;
};
export type PersonaManifestLookDotState = { file: string; fps?: number };
export type PersonaManifestLookDotStates = {
  idle: PersonaManifestLookDotState;
  thinking?: PersonaManifestLookDotState;
  working?: PersonaManifestLookDotState;
  needs_you?: PersonaManifestLookDotState;
  offline?: PersonaManifestLookDotState;
};
export type PersonaManifestLookDot = { size?: number; states: PersonaManifestLookDotStates };
export type PersonaManifestLookItem = {
  id: PersonaManifestLookID;
  name: string;
  names?: PersonaManifestLookTexts;
  subtitle?: string;
  subtitles?: PersonaManifestLookTexts;
  avatar: PersonaManifestLookAvatar;
  colors?: PersonaManifestLookColors;
  dot?: PersonaManifestLookDot;
  app_icon_fallback: PersonaManifestBuiltinLook;
};
export type PersonaManifestTriageTemplateItem = {
  id: PersonaManifestID;
  title: string;
  text: string;
};
export type PersonaManifestAuthRelayItem = {
  id: PersonaManifestID;
  name?: string;
  hosts: Array<PersonaManifestExactHost>;
  paths: Array<string>;
};
export type PersonaManifestSecretProviderItem = {
  id: PersonaManifestID;
  name: string;
  schemes: Array<string>;
};
export type PersonaManifestRepositoryProviderItem = {
  id: PersonaManifestID;
  name: string;
  hosts: Array<string>;
  link_kinds?: Array<PersonaManifestRepositoryLinkLabel>;
  capabilities?: Array<PersonaManifestRepositoryCapability>;
};
export type PersonaManifestTextLookupContributionID = string;
export type PersonaManifestTextLookupItem = {
  id: PersonaManifestTextLookupContributionID;
  name?: string;
  languages?: Array<"en">;
};
export type PersonaManifestCodeIntelligenceContributionID = string;
export type PersonaManifestCodeIntelCapability =
  | "definition"
  | "implementation"
  | "references"
  | "hover"
  | "symbols"
  | "workspace_symbols"
  | "call_hierarchy";
export type PersonaManifestCodeIntelligenceItem = {
  id: PersonaManifestCodeIntelligenceContributionID;
  name?: string;
  capabilities: Array<PersonaManifestCodeIntelCapability>;
  languages?: Array<string>;
};
export type PersonaManifestDiskOffloadItem = {
  id: PersonaManifestID;
  name: string;
  kinds?: Array<PersonaManifestDiskOffloadKind>;
  restore?: boolean;
};
export type PersonaManifestCloudHostItem = {
  id: string;
  name: string;
  vendor: PersonaManifestID;
  custom_actions?: Array<PersonaManifestCloudCustomAction>;
};
export type PersonaManifestCloudCustomAction = {
  id: string;
  title: string;
  safety: PersonaManifestCloudSafety;
  confirm?: string;
};
export type PersonaManifestCloudSafety = "read" | "confirm" | "destructive";
export type PersonaManifestDiskOffloadKind = "file" | "dir" | "app";
export type PersonaManifestMemorySourceItem = { id: PersonaManifestID; name: string };
export type PersonaManifestRepositoryCapability = "pr_status";
export type PersonaManifestRepositoryLinkLabel = {
  kind: PersonaManifestRepositoryLinkKind;
  label: string;
};
export type PersonaManifestRepositoryLinkKind = "issue" | "pull_request";
export type PersonaManifestRoutineContributionID = string;
export type PersonaManifestRoutineFactsItem = {
  id: PersonaManifestRoutineContributionID;
  title: string;
};
export type PersonaManifestMeetingAudioContributionID = string;
export type PersonaManifestMeetingAudioItem = {
  id: PersonaManifestMeetingAudioContributionID;
  name?: string;
  kinds: Array<string>;
};
export type PersonaManifestScheduleContributionID = string;
export type PersonaManifestScheduleItem = {
  id: PersonaManifestScheduleContributionID;
  title: string;
  every_minutes?: number;
  cron?: string;
  durable?: boolean;
};
export type PersonaManifestNotificationCategoryID = string;
export type PersonaManifestNotificationPriority = "P0" | "P1" | "P2";
export type PersonaManifestNotificationCategoryItem = {
  id: PersonaManifestNotificationCategoryID;
  title: string;
  priority?: PersonaManifestNotificationPriority;
};
export type PersonaManifestInboxScopeContributionID = string;
export type PersonaManifestInboxScopeItem = {
  id: PersonaManifestInboxScopeContributionID;
  name: string;
};
export type PersonaManifestErrorReportsItem = {
  id: PersonaManifestID;
  sources?: Array<PersonaProtocolErrorSource>;
};
export type PersonaManifestTunnelItem = { id: PersonaManifestID; name: string };
export type PersonaManifestAgentFilterItem = {
  id: PersonaManifestID;
  title?: string;
  when?: string;
  agents?: Array<"claude" | "codex">;
  originators?: Array<string>;
  added_dirs?: Array<string>;
  first_message_prefixes?: Array<string>;
};
export type PersonaManifestConnectorWritePolicy = {
  action: string;
  reversible?: boolean;
  resource_arg?: string;
  ledger?: "rulebook";
};
export type PersonaManifestConnectorItem = {
  id: string;
  name: string;
  capabilities: Array<string>;
  hosts?: Array<string>;
  agent_tools?: Array<string>;
  unlisted?: Array<string>;
  confirm_always?: Array<string>;
  write_policies?: Array<PersonaManifestConnectorWritePolicy>;
  poll_seconds?: number;
  kinds?: Array<string>;
  kind_descriptions?: Record<string, string>;
  archive_sources?: Array<string>;
  meta_description?: string;
  cli?: string;
  sends_as_user?: boolean;
};
export type PersonaManifestTrackAttention = {
  push_cap?: "P0" | "P1" | "P2";
  deep_default?: "quick" | "deep";
  enter_mode?: "none" | "immersive";
};
export type PersonaManifestTrackSidebar = { group?: string; order?: number; icon?: string };
export type PersonaManifestTrackKindConfig = {
  schema: 1;
  template: "assistant" | "space" | "health";
  user_instructions?: "" | "space_md";
  context: "engineering" | "track" | "none";
  default_categories: Array<"health" | "finance" | "relationships" | "emotion" | "legal_id">;
  tag_focus: Array<"health" | "finance" | "relationships" | "emotion" | "legal_id">;
  rhythms: Array<Record<string, unknown>>;
  attention: PersonaManifestTrackAttention;
  supervision: "leaders" | "routine" | "none";
  usage: Array<Record<string, unknown>>;
  assembly: "assistant" | "track";
  capture_target?: boolean;
  channels: Array<"topics" | "single">;
  sidebar: PersonaManifestTrackSidebar;
};
export type PersonaManifestTrackKindItem = {
  id: PersonaManifestID;
  title: string;
  config: PersonaManifestTrackKindConfig;
};
export type PersonaManifestNamedItem = { id: PersonaManifestID; name?: string };
export type PersonaManifestQuotaItem = {
  id: PersonaManifestID;
  name: string;
  hosts?: Array<PersonaManifestHost>;
};
export type PersonaManifestUsageItem = {
  id: PersonaManifestID;
  name: string;
  hosts?: Array<PersonaManifestHost>;
  direct?: boolean;
  remote_address?: PersonaManifestID;
  remote_key?: PersonaManifestID;
};
export type PersonaManifestProviderItem = {
  id: PersonaManifestID;
  name: string;
  description?: string;
  kind?: "launcher" | "api";
  api?: "messages" | "responses";
  base_url: string;
  model?: string;
  small_model?: string;
  models?: Array<PersonaManifestProviderModel>;
  dynamic_models?: boolean;
  key_hint?: string;
};
export type PersonaManifestProviderModel = { id: string; name?: string };
export type PersonaManifestModelChannelContributionID = string;
export type PersonaManifestModelChannelProtocol =
  | "anthropic_messages"
  | "openai_responses"
  | "openai_chat"
  | "gemini_native";
export type PersonaManifestModelChannelCredentialMode = "hub_managed" | "none";
export type PersonaManifestModelChannelAuthMode = "api_key" | "bearer";
export type PersonaManifestModelChannelCredential = {
  mode: PersonaManifestModelChannelCredentialMode;
  required?: boolean;
  auth?: PersonaManifestModelChannelAuthMode;
  allow_reference?: boolean;
  key_hint?: string;
};
export type PersonaManifestModelChannelStaticEndpoint = {
  protocol: PersonaManifestModelChannelProtocol;
  base_url?: string;
  api?: boolean;
};
export type PersonaManifestModelChannelItem = {
  id: PersonaManifestModelChannelContributionID;
  name: string;
  description?: string;
  dynamic?: boolean;
  default_channel_name?: string;
  protocols: Array<PersonaManifestModelChannelProtocol>;
  supports_direct_api?: boolean;
  base_url?: string;
  endpoints?: Array<PersonaManifestModelChannelStaticEndpoint>;
  models?: Array<PersonaManifestProviderModel>;
  credential?: PersonaManifestModelChannelCredential;
  config_keys?: Array<string>;
  adopt_launchers?: Array<string>;
};
export type PersonaManifestAPIItem = {
  id: PersonaManifestID;
  prefix: PersonaManifestID;
  features?: Array<string>;
  events?: Array<string>;
  receipts?: Array<PersonaManifestAPIReceipt>;
};
export type PersonaManifestAPIReceipt = {
  method: "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  kind: string;
};
export type PersonaManifestAssistantItem = {
  id: PersonaManifestID;
  title?: string;
  skills?: Array<string>;
  instructions?: string;
  gate?: string;
};
export type PersonaManifestMCPServerItem = {
  id: PersonaManifestID;
  title?: string;
  command: string;
  env?: string;
  args?: Array<string>;
  requires?: Array<string>;
  allow?: Array<string>;
  deny?: Array<string>;
};
export type PersonaManifestMCPToolName = string;
export type PersonaManifestMCPToolAccess = "read" | "write";
export type PersonaManifestMCPToolSensitivity = "normal" | "outward" | "high";
export type PersonaManifestMCPToolInputSchema = unknown;
export type PersonaManifestMCPToolItem = {
  id: PersonaManifestMCPToolName;
  description: string;
  input_schema: PersonaManifestMCPToolInputSchema;
  access: PersonaManifestMCPToolAccess;
  sensitivity?: PersonaManifestMCPToolSensitivity;
  agents?: boolean;
};
export type PersonaManifestPromptSectionContributionID = string;
export type PersonaManifestPromptSectionItem = {
  id: PersonaManifestPromptSectionContributionID;
  files: Record<string, string>;
  tools?: Array<PersonaManifestMCPToolName>;
};
export type PersonaManifestUIItem = {
  id: PersonaManifestID;
  title: string;
  placement: PersonaViewPlacement;
  clients?: Array<PersonaViewPlatform>;
  fallback_ui?: PersonaManifestID;
  hosts?: Array<PersonaManifestHost>;
  icon?: PersonaViewNavIcon;
  icon_color?: PersonaViewColor;
  opens?: string;
  connector?: string;
  families?: Array<PersonaViewWidgetFamily>;
  refresh_minutes?: number;
  group?: PersonaManifestUIGroup;
  web_bundle?: PersonaManifestWebBundle;
};
export type PersonaManifestWebBundleTier = "static" | "privileged";
export type PersonaManifestWebBundle = {
  tier: PersonaManifestWebBundleTier;
  entry: PersonaManifestWebBundlePath;
  files: Array<PersonaManifestWebBundleFile>;
  allowed_actions?: Array<string>;
  action_metadata?: Record<string, PersonaManifestWebBundleActionMetadata>;
};
export type PersonaManifestWebBundleActionMetadata = { confirm?: boolean; destructive?: boolean };
export type PersonaManifestWebBundlePath = string;
export type PersonaManifestWebBundleFile = {
  path: PersonaManifestWebBundlePath;
  sha256: string;
  bytes: number;
};
export type PersonaManifestUIGroup = { id: string; title: string };
export type PersonaManifestAgentSourceItem = {
  id: PersonaManifestID;
  name: string;
  providers?: Array<string>;
};
export type PersonaManifestChannelItem = {
  id: string;
  name: string;
  kind: "im" | "mention";
  connector?: string;
  bind?: "qr" | "code" | "fields";
  description?: string;
  capabilities: PersonaManifestChannelCapabilities;
};
export type PersonaManifestChannelCapabilities = {
  images_in?: boolean;
  images_out?: boolean;
  files_in?: boolean;
  voice_in?: boolean;
  format?: "markdown" | "plain";
  max_text?: number;
  asks?: "none" | "text" | "buttons";
  push?: boolean;
  reply_only?: boolean;
  typing?: boolean;
  progress?: boolean;
  threads?: boolean;
};
export type PersonaManifestEventsItem = {
  id: PersonaManifestID;
  subscribe: Array<
    | "assistant.entries.changed"
    | "kb.changed"
    | "kb.forgotten"
    | "inbox.changed"
    | "agent.needs_you"
    | "agent.finished"
    | "agent.changed"
    | "todo.changed"
    | "todo.decision"
    | "leader.changed"
    | "leader.report"
    | "placement.pending"
    | "lark.messages"
  >;
};
export type PersonaManifestShortcutItem = {
  id: PersonaManifestID;
  title: string;
  description?: string;
  params?: Array<PersonaManifestShortcutParam>;
  ui?: string;
};
export type PersonaManifestShortcutParam = {
  name: string;
  title: string;
  kind: PersonaManifestShortcutParamKind;
  choices?: Array<PersonaViewChoice>;
  required?: boolean;
};
export type PersonaManifestShortcutParamKind = "text" | "number" | "toggle" | "choice";
export type PersonaMessagingMessagingCapability =
  | "send"
  | "read"
  | "read_only"
  | "accounts"
  | "pinned"
  | "mentions"
  | "attachments"
  | "attachment_replies"
  | "threads"
  | "topics"
  | "reactions"
  | "read_receipts"
  | "chat_pins"
  | "profiles"
  | "url_previews"
  | "documents"
  | "doc_comments"
  | "posts"
  | "edit_history"
  | "translation";
export type PersonaMessagingMessagingComposerMode = {
  id: string;
  title: string;
  icon?: string;
  description?: string;
  attachments: boolean;
  mentions: boolean;
  prepare?: boolean;
  threads?: boolean;
};
export type PersonaMessagingMessagingLink = {
  hosts: Array<string>;
  paths?: Array<string>;
  opens: string;
};
export type PersonaMessagingMessagingItem = {
  id: string;
  name: string;
  icon?: string;
  capabilities?: Array<string>;
  composer_modes?: Array<PersonaMessagingMessagingComposerMode>;
  settings_ui?: string;
  links?: Array<PersonaMessagingMessagingLink>;
};
export type PersonaMessagingMessagingSource = {
  extension: string;
  id: string;
  name: string;
  icon?: string;
  capabilities?: Array<string>;
  composer_modes?: Array<PersonaMessagingMessagingComposerMode>;
  settings_ui?: string;
  links?: Array<PersonaMessagingMessagingLink>;
};
export type PersonaMessagingMessagingSources = { sources: Array<PersonaMessagingMessagingSource> };
export type PersonaMessagingMessagingStatus = {
  configured: boolean;
  connected: boolean;
  signed_in: boolean;
  name?: string;
  error?: string;
  modes?: Array<string>;
};
export type PersonaMessagingMessagingMe = { account: string; user_id: string; name?: string };
export type PersonaMessagingMessagingAccount = {
  id: string;
  name?: string;
  avatar?: string;
  avatar_url?: string;
  tenant?: string;
  signed_in: boolean;
  unread?: number;
};
export type PersonaMessagingMessagingAccounts = {
  accounts: Array<PersonaMessagingMessagingAccount>;
  default?: string;
};
export type PersonaMessagingMessagingConversationKind = "direct" | "group" | "topic_group" | "bot";
export type PersonaMessagingMessagingConversation = {
  id: string;
  name: string;
  avatar?: string;
  avatar_url?: string;
  kind: PersonaMessagingMessagingConversationKind;
  unread: number;
  marked_unread?: boolean;
  mentioned?: boolean;
  muted?: boolean;
  pinned?: boolean;
  preview: string;
  preview_sender?: string;
  preview_mine?: boolean;
  updated_at?: string;
  read_position?: PersonaMessagingMessagingPosition;
  mention_position?: PersonaMessagingMessagingPosition;
};
export type PersonaMessagingMessagingPosition = string;
export type PersonaMessagingMessagingConversationPage = {
  account?: string;
  conversations: Array<PersonaMessagingMessagingConversation>;
  next_cursor?: string;
};
export type PersonaMessagingMessagingPerson = {
  id?: string;
  name: string;
  avatar?: string;
  avatar_url?: string;
  kind?: "user" | "bot" | "system";
};
export type PersonaMessagingMessagingMembers = { members: Array<PersonaMessagingMessagingPerson> };
export type PersonaMessagingMessagingReplyTo = {
  id: string;
  sender_name?: string;
  summary: string;
  recalled?: boolean;
};
export type PersonaMessagingMessagingThread = { count: number; latest_at?: string };
export type PersonaMessagingMessagingReaction = {
  key: string;
  count: number;
  mine?: boolean;
  users?: Array<string>;
};
export type PersonaMessagingMessagingDecoration = {
  text: string;
  icon?: string;
  tone?: PersonaViewTone;
};
export type PersonaMessagingMessagingAction = {
  id: string;
  title: string;
  icon?: string;
  destructive?: boolean;
  confirm?: string;
};
export type PersonaMessagingMessagingEditVersion = {
  edited_at?: string;
  text: string;
  parts?: Array<PersonaMessagingMessagingPart>;
};
export type PersonaMessagingMessagingMessage = {
  id: string;
  position: PersonaMessagingMessagingPosition;
  created_at?: string;
  sender: PersonaMessagingMessagingPerson;
  mine: boolean;
  client_id?: string;
  state?: "pending" | "failed";
  parts: Array<PersonaMessagingMessagingPart>;
  text: string;
  reply_to?: PersonaMessagingMessagingReplyTo;
  thread?: PersonaMessagingMessagingThread;
  reactions?: Array<PersonaMessagingMessagingReaction>;
  edited?: boolean;
  edit_history?: Array<PersonaMessagingMessagingEditVersion>;
  recalled?: boolean;
  decorations?: Array<PersonaMessagingMessagingDecoration>;
  private?: boolean;
  private_text?: string;
  actions?: Array<PersonaMessagingMessagingAction>;
  can_pin?: boolean;
  can_unpin?: boolean;
  can_reply?: boolean;
  can_react?: boolean;
  read?: boolean;
};
export type PersonaMessagingMessagingMessagePage = {
  account?: string;
  messages: Array<PersonaMessagingMessagingMessage>;
  has_older: boolean;
  has_newer?: boolean;
  older_cursor?: string;
  newer_cursor?: string;
  root?: PersonaMessagingMessagingMessage;
  topic?: boolean;
};
export type PersonaMessagingMessagingMessageAnswer = {
  account?: string;
  message: PersonaMessagingMessagingMessage;
};
export type PersonaMessagingMessagingMarks = "bold" | "italic" | "underline" | "strike" | "code";
export type PersonaMessagingMessagingBlock =
  | "paragraph"
  | "heading1"
  | "heading2"
  | "heading3"
  | "quote"
  | "code"
  | "list_item";
export type PersonaMessagingMessagingList = { ordered: boolean; level?: number; start?: number };
export type PersonaMessagingMessagingMediaSize = { media: string; width?: number; height?: number };
export type PersonaMessagingMessagingField = { label: string; value: string };
export type PersonaMessagingMessagingPreview = { sender_name?: string; text: string };
export type PersonaMessagingMessagingPart =
  | PersonaMessagingMessagingTextPart
  | PersonaMessagingMessagingMentionPart
  | PersonaMessagingMessagingLinkPart
  | PersonaMessagingMessagingEmojiPart
  | PersonaMessagingMessagingStickerPart
  | PersonaMessagingMessagingImagePart
  | PersonaMessagingMessagingFilePart
  | PersonaMessagingMessagingVideoPart
  | PersonaMessagingMessagingAudioPart
  | PersonaMessagingMessagingCodePart
  | PersonaMessagingMessagingDividerPart
  | PersonaMessagingMessagingCardPart
  | PersonaMessagingMessagingForwardPart
  | PersonaMessagingMessagingSharePart
  | PersonaMessagingMessagingSystemPart;
export type PersonaMessagingMessagingTextPart = {
  kind: "text";
  text: string;
  marks?: Array<PersonaMessagingMessagingMarks>;
  url?: string;
  block?: PersonaMessagingMessagingBlock;
  list?: PersonaMessagingMessagingList;
  block_id?: string;
};
export type PersonaMessagingMessagingMentionPart = {
  kind: "mention";
  text: string;
  user_id?: string;
  all?: boolean;
  block?: PersonaMessagingMessagingBlock;
  list?: PersonaMessagingMessagingList;
  block_id?: string;
};
export type PersonaMessagingMessagingLinkPart = {
  kind: "link";
  text: string;
  url: string;
  block?: PersonaMessagingMessagingBlock;
  list?: PersonaMessagingMessagingList;
  block_id?: string;
};
export type PersonaMessagingMessagingEmojiPart = {
  kind: "emoji";
  key: string;
  text: string;
  block?: PersonaMessagingMessagingBlock;
  list?: PersonaMessagingMessagingList;
  block_id?: string;
};
export type PersonaMessagingMessagingStickerPart = {
  kind: "sticker";
  media: string;
  width?: number;
  height?: number;
  text?: string;
};
export type PersonaMessagingMessagingImagePart = {
  kind: "image";
  media: string;
  width?: number;
  height?: number;
  text?: string;
};
export type PersonaMessagingMessagingFilePart = {
  kind: "file";
  name: string;
  media?: string;
  size?: number;
  ext?: string;
  expired?: boolean;
  text?: string;
};
export type PersonaMessagingMessagingVideoPart = {
  kind: "video";
  media: string;
  duration_ms?: number;
  poster?: PersonaMessagingMessagingMediaSize;
  text?: string;
};
export type PersonaMessagingMessagingAudioPart = {
  kind: "audio";
  media: string;
  duration_ms?: number;
  text?: string;
};
export type PersonaMessagingMessagingCodePart = { kind: "code"; text: string; language?: string };
export type PersonaMessagingMessagingDividerPart = { kind: "divider"; text?: string };
export type PersonaMessagingMessagingCardPart = {
  kind: "card";
  view: PersonaViewView;
  text?: string;
};
export type PersonaMessagingMessagingForwardPart = {
  kind: "forward";
  title: string;
  messages?: Array<PersonaMessagingMessagingMessage>;
  previews?: Array<PersonaMessagingMessagingPreview>;
  count?: number;
  text?: string;
};
export type PersonaMessagingMessagingSharePart = {
  kind: "share";
  title: string;
  subtitle?: string;
  image?: PersonaMessagingMessagingMediaSize;
  fields?: Array<PersonaMessagingMessagingField>;
  url?: string;
  text?: string;
};
export type PersonaMessagingMessagingSystemPart = { kind: "system"; text: string };
export type PersonaMessagingMessagingMention = { user_id: string; name: string };
export type PersonaMessagingMessagingOutgoing = {
  client_id: string;
  text: string;
  mentions?: Array<PersonaMessagingMessagingMention>;
  reply_to?: string;
  thread?: boolean;
  mode?: string;
  prepared?: string;
  expect_user?: string;
};
export type PersonaMessagingMessagingSendReceipt = { message_id?: string };
export type PersonaMessagingMessagingCompose = {
  mode: string;
  text: string;
  reply_to?: string;
  values?: Record<string, string>;
};
export type PersonaMessagingMessagingComposeAnswer = {
  ready?: boolean;
  token?: string;
  view?: PersonaViewView;
};
export type PersonaMessagingMessagingReadReport = {
  position: PersonaMessagingMessagingPosition;
  message_ids?: Array<string>;
};
export type PersonaMessagingMessagingReadState = {
  message_id: string;
  read: number;
  unread: number;
};
export type PersonaMessagingMessagingReadStates = {
  states: Array<PersonaMessagingMessagingReadState>;
};
export type PersonaMessagingMessagingChatPin = {
  id: string;
  message_id: string;
  message?: PersonaMessagingMessagingMessage;
  operator_name?: string;
  created_at?: string;
};
export type PersonaMessagingMessagingChatPins = {
  account?: string;
  items: Array<PersonaMessagingMessagingChatPin>;
  next_cursor?: string;
  total?: number;
};
export type PersonaMessagingMessagingPinTarget = {
  message: PersonaMessagingMessagingMessage;
  root?: PersonaMessagingMessagingMessage;
  page: PersonaMessagingMessagingMessagePage;
};
export type PersonaMessagingMessagingPinTargetAnswer = {
  account?: string;
  target: PersonaMessagingMessagingPinTarget;
};
export type PersonaMessagingMessagingPinAnswer = { account?: string; pinned: boolean };
export type PersonaMessagingMessagingEmoji = { label: string; url?: string };
export type PersonaMessagingMessagingEmojiGroup = { title: string; keys: Array<string> };
export type PersonaMessagingMessagingEmojis = {
  emojis: Record<string, PersonaMessagingMessagingEmoji>;
  groups?: Array<PersonaMessagingMessagingEmojiGroup>;
};
export type PersonaMessagingMessagingQuickReactions = { keys: Array<string> };
export type PersonaMessagingMessagingURLPreview = {
  url: string;
  title?: string;
  host?: string;
  summary?: string;
  image?: PersonaMessagingMessagingMediaSize;
  author?: PersonaMessagingMessagingPerson;
};
export type PersonaMessagingMessagingProfileField = {
  label: string;
  value: string;
  url?: string;
  person?: string;
};
export type PersonaMessagingMessagingProfile = {
  id: string;
  name: string;
  avatar?: string;
  avatar_url?: string;
  cover?: string;
  kind?: "user" | "bot";
  subtitle?: string;
  status?: string;
  description?: string;
  fields?: Array<PersonaMessagingMessagingProfileField>;
  can_chat?: boolean;
};
export type PersonaMessagingMessagingChatOpened = { conversation_id: string };
export type PersonaMessagingMessagingDocBlockKind =
  | "heading"
  | "paragraph"
  | "list"
  | "quote"
  | "code"
  | "callout"
  | "table"
  | "image"
  | "divider"
  | "embed";
export type PersonaMessagingMessagingDocBlock = {
  id?: string;
  kind: PersonaMessagingMessagingDocBlockKind;
  level?: number;
  ordered?: boolean;
  language?: string;
  parts?: Array<PersonaMessagingMessagingPart>;
  items?: Array<PersonaMessagingMessagingDocBlock>;
  rows?: Array<Array<PersonaMessagingMessagingDocBlock>>;
  image?: PersonaMessagingMessagingMediaSize;
  title?: string;
  url?: string;
};
export type PersonaMessagingMessagingDocPermission = { copy?: boolean; export?: boolean };
export type PersonaMessagingMessagingDocument = {
  title: string;
  url: string;
  blocks: Array<PersonaMessagingMessagingDocBlock>;
  permission?: PersonaMessagingMessagingDocPermission;
  partial?: boolean;
};
export type PersonaMessagingMessagingCommentReply = {
  id: string;
  author: PersonaMessagingMessagingPerson;
  parts: Array<PersonaMessagingMessagingPart>;
  created_at?: string;
  edited?: boolean;
};
export type PersonaMessagingMessagingCommentThread = {
  id: string;
  quote?: string;
  block_id?: string;
  resolved: boolean;
  replies: Array<PersonaMessagingMessagingCommentReply>;
};
export type PersonaMessagingMessagingCommentThreads = {
  threads: Array<PersonaMessagingMessagingCommentThread>;
};
export type PersonaMessagingMessagingCommentWrite = {
  url: string;
  parts: Array<PersonaMessagingMessagingPart>;
  mentions?: Array<PersonaMessagingMessagingMention>;
  quote?: string;
  block_id?: string;
  client_id: string;
};
export type PersonaMessagingMessagingResolve = { url: string; resolved: boolean };
export type PersonaMessagingMessagingPostImage = { media: string; width?: number; height?: number };
export type PersonaMessagingMessagingPost = {
  id: string;
  author: PersonaMessagingMessagingPerson;
  parts: Array<PersonaMessagingMessagingPart>;
  images?: Array<PersonaMessagingMessagingPostImage>;
  reactions?: Array<PersonaMessagingMessagingReaction>;
  comment_count?: number;
  created_at?: string;
  categories?: Array<string>;
};
export type PersonaMessagingMessagingPostComment = {
  id: string;
  author: PersonaMessagingMessagingPerson;
  parts: Array<PersonaMessagingMessagingPart>;
  created_at?: string;
  hot?: boolean;
};
export type PersonaMessagingMessagingPostComments = {
  comments: Array<PersonaMessagingMessagingPostComment>;
};
export type PersonaMessagingMessagingChanged = {
  source: string;
  conversations?: Array<string>;
  account?: string;
  settings_changed?: boolean;
};
export type PersonaMessagingMessagingConversationRef = {
  source: string;
  id: string;
  account?: string;
  start_position?: PersonaMessagingMessagingPosition;
  read_position?: PersonaMessagingMessagingPosition;
  mention_position?: PersonaMessagingMessagingPosition;
};
export type PersonaMessagingMessagingError = {
  error: string;
  code?:
    | "not_signed_in"
    | "account_changed"
    | "input_required"
    | "result_unknown"
    | "unsupported"
    | "rate_limited"
    | "op_id_reused"
    | "not_found"
    | "extension_bad_response";
  view?: PersonaViewView;
};
export type PersonaProtocolFrame = {
  id?: string;
  method?: string;
  event?: string;
  params?: unknown;
  result?: unknown;
  error?: PersonaProtocolRPCError;
};
export type PersonaProtocolRPCError = { message: string; code?: string; data?: unknown };
export type PersonaProtocolErrorCode =
  | "not_initialized"
  | "unknown_method"
  | "wrong_protocol"
  | "no_capability"
  | "no_contribution"
  | "permission_denied"
  | "browser_site_denied"
  | "browser_site_guard_unavailable"
  | "timeout"
  | "unsupported";
export type PersonaProtocolMethod = "initialize" | "ping" | "manifest";
export type PersonaProtocolAuthState = "signed_out" | "pending" | "signed_in" | "expired" | "error";
export type PersonaProtocolAuthStatus = {
  state: PersonaProtocolAuthState;
  account?: string;
  message?: string;
  expires_at?: string;
};
export type PersonaProtocolAuthPromptKind = "device_code" | "qr" | "loopback_oauth";
export type PersonaProtocolAuthPromptState = string;
export type PersonaProtocolAuthStepParams = {
  step: string;
  values?: Record<string, string>;
  callback_url?: string;
};
export type PersonaProtocolAuthField = {
  name: string;
  label: string;
  secret?: boolean;
  placeholder?: string;
};
export type PersonaProtocolAuthPrompt = {
  step?: string;
  fields?: Array<PersonaProtocolAuthField>;
  kind?: PersonaProtocolAuthPromptKind;
  url?: string;
  state?: string;
  user_code?: string;
  interval?: number;
  hint?: string;
  error?: string;
  done?: boolean;
  account?: string;
  expires_at?: string;
};
export type PersonaProtocolSettingsCheckParams = {
  config: unknown;
  secrets: Record<string, string>;
  proxy?: string;
};
export type PersonaProtocolSettingsCheckResult = { ok: boolean; error?: string };
export type PersonaProtocolHubRole = "center" | "member";
export type PersonaProtocolHubCapability =
  | "inbox_group"
  | "inbox_group_state"
  | "tool_images"
  | "tool_views"
  | "release_entities"
  | "memory_applicability"
  | "memory_applicability_reincluded"
  | "assistant_session_places"
  | "style_cards";
export type PersonaProtocolInitializeParams = {
  protocol: 1;
  hub: PersonaProtocolHubInfo;
  extension?: PersonaProtocolExtensionInfo;
  plugin?: PersonaProtocolExtensionInfo;
  config?: unknown;
  inbox_visibility?: unknown;
  secrets?: Record<string, string>;
  granted: PersonaManifestPermissions;
  active?: Record<string, Array<string>>;
  contributions_to_me?: Record<string, Array<PersonaProtocolExportedContribution>>;
};
export type PersonaProtocolExportedContribution = { extension: string; item: unknown };
export type PersonaProtocolHubInfo = {
  build: number;
  extension_points: Record<string, number>;
  role?: PersonaProtocolHubRole;
  timezone?: string;
  locale?: string;
  capabilities?: Array<string>;
  url?: string;
  token?: string;
  scopes?: Array<string>;
};
export type PersonaProtocolExtensionInfo = {
  id: string;
  version: string;
  dir?: string;
  data_dir?: string;
};
export type PersonaProtocolInitializeResult = {
  protocol: 1;
  id: string;
  version: string;
  contributes?: Record<string, unknown>;
  ui_page_cancellation?: 1;
};
export type PersonaProtocolViewerDeviceID = string;
export type PersonaProtocolUIParams = {
  contribution: string;
  state: string;
  action?: string;
  values?: Record<string, string>;
  owner_ui_token?: string;
  placement: PersonaViewPlacement;
  size: PersonaViewSize;
  ui_version: number;
  tz?: string;
  locale?: string;
  platform?: PersonaViewPlatform;
  viewer_device_id?: PersonaProtocolViewerDeviceID;
  machine?: PersonaProtocolUIMachine;
  launcher?: PersonaProtocolUILauncher;
  item?: PersonaProtocolUIInboxItem;
};
export type PersonaProtocolUIImageParams = {
  contribution: string;
  ref: string;
  width?: number;
  placement?: PersonaViewPlacement;
};
export type PersonaProtocolUIImage = { mime: string; data: string; max_age?: number };
export type PersonaProtocolUIMachine = { id: string; name: string; os?: string; online: boolean };
export type PersonaProtocolUILauncher = { name: string; base_url: string; query_id: string };
export type PersonaProtocolUIInboxItem = {
  id: string;
  title: string;
  summary?: string;
  tier?: string;
  reason?: string;
  done: boolean;
  meta: unknown;
  extra?: Record<string, unknown>;
  count?: number;
  started_at?: string;
};
export type PersonaProtocolBadgeEvent = {
  contribution: string;
  text?: string;
  tone?: PersonaViewTone;
};
export type PersonaProtocolInvalidateEvent = { contribution?: string };
export type PersonaProtocolUIContext = {
  launcher?: string;
  machine?: string;
  item?: string;
  size?: PersonaViewSize;
  tz?: string;
  locale?: string;
  platform?: PersonaViewPlatform;
  ui_version?: number;
  unsupported?: Array<string>;
  stream?: PersonaStreamUIStreamCapability;
};
export type PersonaProtocolUIRequest = {
  context?: PersonaProtocolUIContext;
  state?: string;
  action?: string;
  values?: Record<string, string>;
};
export type PersonaProtocolUIPlace = {
  extension?: string;
  extension_name?: string;
  plugin?: string;
  plugin_name?: string;
  id: string;
  title: string;
  placement: PersonaViewPlacement;
  size?: PersonaViewSize;
  icon?: PersonaViewNavIcon;
  opens?: string;
  badge?: PersonaViewBadge;
  connector?: string;
  group?: PersonaManifestUIGroup;
  icon_color?: PersonaViewColor;
};
export type PersonaProtocolUIPlaces = { ui: Array<PersonaProtocolUIPlace> };
export type PersonaProtocolWidgetPlace = {
  extension: string;
  extension_name?: string;
  id: string;
  title: string;
  families: Array<PersonaViewWidgetFamily>;
  refresh_minutes: number;
  opens?: string;
};
export type PersonaProtocolWidgetPlaces = { widgets: Array<PersonaProtocolWidgetPlace> };
export type PersonaProtocolWidgetRequest = { context?: PersonaProtocolUIContext };
export type PersonaProtocolWidgetAnswer = { view: PersonaViewView; expires_at: string };
export type PersonaProtocolDeviceWidget = {
  extension: string;
  id: string;
  family: PersonaViewWidgetFamily;
};
export type PersonaProtocolDeviceWidgets = { widgets: Array<PersonaProtocolDeviceWidget> };
export type PersonaProtocolWidgetPush = { extension: string; id: string };
export type PersonaProtocolShortcutPlace = {
  extension: string;
  extension_name?: string;
  id: string;
  title: string;
  description?: string;
  params?: Array<PersonaManifestShortcutParam>;
  ui?: string;
};
export type PersonaProtocolShortcutPlaces = { shortcuts: Array<PersonaProtocolShortcutPlace> };
export type PersonaProtocolShortcutRequest = {
  values?: Record<string, string>;
  context?: PersonaProtocolUIContext;
};
export type PersonaProtocolShortcutRunParams = {
  contribution: string;
  values: Record<string, string>;
  ui_version: number;
  tz?: string;
  locale?: string;
  platform?: PersonaViewPlatform;
};
export type PersonaProtocolShortcutResult = { text?: string; view?: PersonaViewView };
export type PersonaProtocolNotifyAction = {
  id: string;
  title: string;
  role?: PersonaViewButtonRole;
  foreground?: boolean;
  input?: PersonaProtocolNotifyActionInput;
};
export type PersonaProtocolNotifyActionInput = { placeholder?: string };
export type PersonaProtocolErrorSource =
  | "hub"
  | "manager"
  | "web"
  | "android"
  | "ios"
  | "mac"
  | "watch"
  | "vision";
export type PersonaProtocolErrorKind = "exception" | "crash" | "anr" | "panic" | "log";
export type PersonaProtocolErrorLevel = "fatal" | "error" | "warning";
export type PersonaProtocolErrorFrame = {
  function?: string;
  module?: string;
  file?: string;
  line?: number;
  column?: number;
  in_app?: boolean;
};
export type PersonaProtocolErrorException = {
  type: string;
  value?: string;
  frames?: Array<PersonaProtocolErrorFrame>;
};
export type PersonaProtocolErrorBreadcrumb = {
  time?: string;
  category: string;
  message?: string;
  level?: string;
};
export type PersonaProtocolErrorReport = {
  id: string;
  source: PersonaProtocolErrorSource;
  kind: PersonaProtocolErrorKind;
  level: PersonaProtocolErrorLevel;
  time: string;
  release?: string;
  build?: string;
  commit?: string;
  os?: string;
  os_version?: string;
  device_model?: string;
  message?: string;
  exceptions?: Array<PersonaProtocolErrorException>;
  breadcrumbs?: Array<PersonaProtocolErrorBreadcrumb>;
  tags?: Record<string, string>;
  previous_launch?: boolean;
  fingerprint?: string;
  count?: number;
  received_at?: string;
};
export type PersonaProtocolErrorReportsDeliver = {
  contribution: string;
  reports: Array<PersonaProtocolErrorReport>;
};
export type PersonaProtocolAuthRelayCompleteParams = { contribution: string; url: string };
export type PersonaProtocolAuthRelayStatus = "done" | "manual" | "failed";
export type PersonaProtocolAuthRelayReason =
  | "not_handled"
  | "not_signed_in"
  | "new_permissions"
  | "app_not_allowed"
  | "unknown_page"
  | "unavailable"
  | "not_confirmed"
  | "expired";
export type PersonaProtocolAuthRelayResult = {
  status: PersonaProtocolAuthRelayStatus;
  app?: string;
  reason?: PersonaProtocolAuthRelayReason;
};
export type PersonaProtocolTextLookupStateParams = { contribution: string };
export type PersonaProtocolTextLookupStateResult = {
  underline_saved: boolean;
  words?: Array<string>;
};
export type PersonaProtocolTextLookupLookupParams = {
  contribution: string;
  word: string;
  context?: string;
  lang: string;
  ui_lang: string;
};
export type PersonaProtocolTextLookupSense = { pos?: string; text: string };
export type PersonaProtocolTextLookupLookupResult = {
  found: boolean;
  word: string;
  lemma?: string;
  phonetic?: string;
  senses?: Array<PersonaProtocolTextLookupSense>;
  saved: boolean;
};
export type PersonaProtocolTextLookupSaveParams = {
  contribution: string;
  word: string;
  context?: string;
  source?: string;
};
export type PersonaProtocolTextLookupRemoveParams = { contribution: string; word: string };
export type PersonaProtocolTextLookupSavedResult = { saved: boolean };
export type PersonaProtocolSecretPurpose = {
  kind: "extension" | "launcher" | "agent_run" | "fill";
  id: string;
  machine?: string;
  session?: string;
};
export type PersonaProtocolSecretsDescribeParams = { contribution: string; reference: string };
export type PersonaProtocolSecretsDescribeResult = {
  title: string;
  detail?: string;
  websites?: Array<string>;
  kind?: PersonaProtocolSecretFieldKind;
};
export type PersonaProtocolSecretFieldKind = "concealed" | "otp" | "text";
export type PersonaProtocolSecretsResolveParams = {
  contribution: string;
  reference: string;
  purpose: PersonaProtocolSecretPurpose;
  quiet?: boolean;
};
export type PersonaProtocolSecretsResolveResult = { value: string };
export type PersonaProtocolSecretStoreField = {
  name: string;
  type?: "STRING" | "CONCEALED" | "OTP";
  delete?: boolean;
  keep_value?: boolean;
};
export type PersonaProtocolSecretStoreTarget = {
  operation: "create" | "edit";
  vault: string;
  item?: string;
  title?: string;
  category?: string;
  fields: Array<PersonaProtocolSecretStoreField>;
};
export type PersonaProtocolSecretStoreParams = {
  contribution?: string;
  phase: "describe" | "prepare" | "commit";
  target: PersonaProtocolSecretStoreTarget;
  machine: string;
  session: string;
  key_id?: string;
  sealed?: string;
};
export type PersonaProtocolSecretStoreResult = {
  target: PersonaProtocolSecretStoreTarget;
  vault_name?: string;
  key?: string;
  key_id?: string;
  references?: Record<string, string>;
};
export type PersonaProtocolSecretsUsedEvent = {
  contribution: string;
  reference: string;
  purpose: PersonaProtocolSecretPurpose;
  at: string;
  approved_by?: string;
};
export type PersonaProtocolExtensionNotification = {
  extension: string;
  ui?: string;
  state?: string;
  actions?: Array<PersonaProtocolNotifyAction>;
  category?: PersonaManifestNotificationCategoryID;
};
export type PersonaStreamUIStreamItem = PersonaViewComponent;
export type PersonaStreamUIStreamSection = PersonaViewSection;
export type PersonaStreamUIStreamView = PersonaViewView;
export type PersonaStreamUIStreamKey = string;
export type PersonaStreamUIStreamID = string;
export type PersonaStreamUIStreamVersion = number;
export type PersonaStreamUIStreamScalar = null | boolean | number | string;
export type PersonaStreamUIStreamValue =
  | PersonaStreamUIStreamScalar
  | Array<PersonaStreamUIStreamScalar>
  | Record<string, PersonaStreamUIStreamScalar>;
export type PersonaStreamUIStreamCapability = { protocol: 1; components: Array<string> };
export type PersonaStreamUIStreamSnapshot = {
  protocol: 1;
  session: PersonaStreamUIStreamID;
  epoch: PersonaStreamUIStreamID;
  version: PersonaStreamUIStreamVersion;
  root_key: PersonaStreamUIStreamKey;
  view: PersonaStreamUIStreamView;
};
export type PersonaStreamUIStreamDelta = {
  protocol: 1;
  session: PersonaStreamUIStreamID;
  epoch: PersonaStreamUIStreamID;
  base_version: PersonaStreamUIStreamVersion;
  version: PersonaStreamUIStreamVersion;
  operations: Array<PersonaStreamUIStreamOperation>;
};
export type PersonaStreamUIStreamEvent = {
  protocol: 1;
  session: PersonaStreamUIStreamID;
  epoch: PersonaStreamUIStreamID;
  version: PersonaStreamUIStreamVersion;
  event_id: PersonaStreamUIStreamID;
  key: PersonaStreamUIStreamKey;
  action: PersonaStreamUIStreamID;
  event: "press" | "change" | "submit";
  value: PersonaStreamUIStreamValue;
};
export type PersonaStreamUIStreamOperation =
  | PersonaStreamUIStreamReplace
  | PersonaStreamUIStreamInsert
  | PersonaStreamUIStreamRemove
  | PersonaStreamUIStreamMove;
export type PersonaStreamUIStreamReplace = {
  op: "replace";
  key: PersonaStreamUIStreamKey;
  view?: PersonaStreamUIStreamView;
  section?: PersonaStreamUIStreamSection;
  item?: PersonaStreamUIStreamItem;
};
export type PersonaStreamUIStreamInsert = {
  op: "insert";
  parent: PersonaStreamUIStreamKey;
  before?: PersonaStreamUIStreamKey;
  section?: PersonaStreamUIStreamSection;
  item?: PersonaStreamUIStreamItem;
};
export type PersonaStreamUIStreamRemove = { op: "remove"; key: PersonaStreamUIStreamKey };
export type PersonaStreamUIStreamMove = {
  op: "move";
  key: PersonaStreamUIStreamKey;
  parent: PersonaStreamUIStreamKey;
  before?: PersonaStreamUIStreamKey;
};
export type PersonaStreamUIStreamRequest =
  | PersonaStreamUIStreamOpenRequest
  | PersonaStreamUIStreamCloseRequest
  | PersonaStreamUIStreamSuspendRequest
  | PersonaStreamUIStreamResumeRequest
  | PersonaStreamUIStreamEventRequest
  | PersonaStreamUIStreamSnapshotRequest;
export type PersonaStreamUIStreamOpenRequest = {
  request: "open";
  protocol: 1;
  request_id: PersonaStreamUIStreamID;
  extension: PersonaStreamUIStreamID;
  contribution: PersonaStreamUIStreamID;
  context: PersonaProtocolUIContext;
  state: string;
};
export type PersonaStreamUIStreamCloseRequest = {
  request: "close";
  protocol: 1;
  request_id: PersonaStreamUIStreamID;
  session: PersonaStreamUIStreamID;
  epoch: PersonaStreamUIStreamID;
};
export type PersonaStreamUIStreamSuspendRequest = {
  request: "suspend";
  protocol: 1;
  request_id: PersonaStreamUIStreamID;
  session: PersonaStreamUIStreamID;
  epoch: PersonaStreamUIStreamID;
};
export type PersonaStreamUIStreamResumeRequest = {
  request: "resume";
  protocol: 1;
  request_id: PersonaStreamUIStreamID;
  session: PersonaStreamUIStreamID;
  epoch: PersonaStreamUIStreamID;
  version: PersonaStreamUIStreamVersion;
};
export type PersonaStreamUIStreamEventRequest = {
  request: "event";
  protocol: 1;
  request_id: PersonaStreamUIStreamID;
  interaction: PersonaStreamUIStreamEvent;
};
export type PersonaStreamUIStreamSnapshotRequest = {
  request: "snapshot";
  protocol: 1;
  request_id: PersonaStreamUIStreamID;
  session: PersonaStreamUIStreamID;
  epoch: PersonaStreamUIStreamID;
  version: PersonaStreamUIStreamVersion;
};
export type PersonaStreamUIStreamClientEnvelope = {
  type: "extension_ui_stream";
  manager?: string;
  request?: PersonaStreamUIStreamRequest;
};
export type PersonaStreamUIStreamActionResult = {
  toast?: string;
  open_url?: string;
  push?: PersonaStreamUIStreamPush;
  pop?: boolean;
  lines?: PersonaStreamUIStreamFileLines;
};
export type PersonaStreamUIStreamPush = { ui?: string; state?: string; title?: string };
export type PersonaStreamUIStreamFileLines = {
  path: string;
  side?: PersonaViewDiffSide;
  start: number;
  lines: Array<string>;
  total?: number;
};
export type PersonaStreamUIStreamReceipt = {
  session: string;
  epoch: string;
  event_id: string;
  version: number;
  status: "accepted" | "ambiguous" | "rejected";
  result?: PersonaStreamUIStreamActionResult;
};
export type PersonaStreamUIStreamFailure = { code: string; message: string };
export type PersonaStreamUIStreamSnapshotEnvelope = {
  type: "extension_ui_stream";
  kind: "snapshot";
  request_id?: string;
  manager?: string;
  snapshot: PersonaStreamUIStreamSnapshot;
};
export type PersonaStreamUIStreamDeltaEnvelope = {
  type: "extension_ui_stream";
  kind: "delta";
  request_id?: string;
  manager?: string;
  delta: PersonaStreamUIStreamDelta;
};
export type PersonaStreamUIStreamReceiptEnvelope = {
  type: "extension_ui_stream";
  kind: "receipt";
  request_id?: string;
  manager?: string;
  receipt: PersonaStreamUIStreamReceipt;
};
export type PersonaStreamUIStreamErrorEnvelope = {
  type: "extension_ui_stream";
  kind: "error";
  request_id?: string;
  manager?: string;
  error: PersonaStreamUIStreamFailure;
};
export type PersonaStreamUIStreamClosedEnvelope = {
  type: "extension_ui_stream";
  kind: "closed";
  request_id?: string;
  manager?: string;
  session: string;
};
export type PersonaStreamUIStreamServerEnvelope =
  | PersonaStreamUIStreamSnapshotEnvelope
  | PersonaStreamUIStreamDeltaEnvelope
  | PersonaStreamUIStreamReceiptEnvelope
  | PersonaStreamUIStreamErrorEnvelope
  | PersonaStreamUIStreamClosedEnvelope
  | PersonaStreamUIStreamSuspendedEnvelope;
export type PersonaStreamUIStreamSuspendedEnvelope = {
  type: "extension_ui_stream";
  kind: "suspended";
  request_id?: string;
  manager?: string;
  session: string;
};
export type PersonaStreamUIPageSnapshot = {
  generation: PersonaStreamUIStreamID;
  version: PersonaStreamUIStreamVersion;
  rootKey: PersonaStreamUIStreamKey;
  view: PersonaStreamUIStreamView;
};
export type PersonaStreamSurfaceID = string;
export type PersonaStreamSurfaceStreamSeq = number;
export type PersonaStreamSurfaceBeginFrame = {
  op: "surface_begin";
  protocol: 2;
  surface_id: PersonaStreamSurfaceID;
  seq: PersonaStreamSurfaceStreamSeq;
  ui_version: number;
  title?: string;
  fallback: string;
  display_mode?: PersonaViewViewDisplayMode;
  model?: PersonaViewDataModel;
};
export type PersonaStreamSurfacePatchModelFrame = {
  op: "patch_model";
  protocol: 2;
  surface_id: PersonaStreamSurfaceID;
  seq: PersonaStreamSurfaceStreamSeq;
  patch: PersonaViewDataModel;
};
export type PersonaStreamSurfacePatchSectionFrame = {
  op: "patch_section";
  protocol: 2;
  surface_id: PersonaStreamSurfaceID;
  seq: PersonaStreamSurfaceStreamSeq;
  section_key: PersonaStreamUIStreamKey;
  title?: string;
  footer?: string;
  before_section?: PersonaStreamUIStreamKey;
  remove?: boolean;
};
export type PersonaStreamSurfacePatchItemFrame = {
  op: "patch_item";
  protocol: 2;
  surface_id: PersonaStreamSurfaceID;
  seq: PersonaStreamSurfaceStreamSeq;
  section_key: PersonaStreamUIStreamKey;
  item_key: PersonaStreamUIStreamKey;
  before_item?: PersonaStreamUIStreamKey;
  item?: PersonaViewComponent;
  remove?: boolean;
};
export type PersonaStreamSurfaceCommitFrame = {
  op: "surface_commit";
  protocol: 2;
  surface_id: PersonaStreamSurfaceID;
  seq: PersonaStreamSurfaceStreamSeq;
  registered?: boolean;
  view_key?: string;
  version?: PersonaStreamUIStreamVersion;
};
export type PersonaStreamSurfaceAbortFrame = {
  op: "surface_abort";
  protocol: 2;
  surface_id: PersonaStreamSurfaceID;
  seq: PersonaStreamSurfaceStreamSeq;
  reason?: string;
  fallback?: string;
};
export type PersonaStreamSurfaceStreamFrame =
  | PersonaStreamSurfaceBeginFrame
  | PersonaStreamSurfacePatchModelFrame
  | PersonaStreamSurfacePatchSectionFrame
  | PersonaStreamSurfacePatchItemFrame
  | PersonaStreamSurfaceCommitFrame
  | PersonaStreamSurfaceAbortFrame;
export type PersonaStreamSurfaceStreamEnvelopeType = "assistant_surface_stream";
export type PersonaStreamSurfaceStreamEnvelope = {
  type: PersonaStreamSurfaceStreamEnvelopeType;
  conversation: string;
  surface_id: PersonaStreamSurfaceID;
  readonly: boolean;
  frame?: PersonaStreamSurfaceStreamFrame;
};
export type PersonaOffloadOffloadState = "ready" | "needs_install" | "needs_setup" | "unavailable";
export type PersonaOffloadOffloadItemKind =
  | "file"
  | "dir"
  | "app"
  | "app_data"
  | "bundle"
  | "session"
  | "other";
export type PersonaOffloadOffloadAction = "offload" | "restore";
export type PersonaOffloadOffloadRunStatus = "started" | "needs_install" | "refused" | "ok";
export type PersonaOffloadOffloadJobState = "running" | "done" | "failed" | "canceled";
export type PersonaOffloadOffloadPhase =
  | "install"
  | "check"
  | "upload"
  | "verify"
  | "cleanup"
  | "download";
export type PersonaOffloadOffloadJobItemStatus =
  | "pending"
  | "running"
  | "done"
  | "failed"
  | "skipped";
export type PersonaOffloadOffloadTool = {
  name: string;
  title?: string;
  version?: string;
  installed: boolean;
  source?: string;
  detail?: string;
};
export type PersonaOffloadOffloadItem = {
  id: string;
  name: string;
  kind: PersonaOffloadOffloadItemKind;
  bytes: number;
  stored_bytes?: number;
  origin_path?: string;
  stub_path?: string;
  local_bytes?: number;
  offloaded_at?: number;
  used_at?: number;
  group?: string;
  restorable: boolean;
};
export type PersonaOffloadOffloadMore = { count: number; bytes: number };
export type PersonaOffloadOffloadInventoryParams = {
  contribution: PersonaManifestID;
  locale: string;
  machine: PersonaProtocolUIMachine;
  refresh?: boolean;
};
export type PersonaOffloadOffloadInventory = {
  state: PersonaOffloadOffloadState;
  detail?: string;
  tool?: PersonaOffloadOffloadTool;
  at: number;
  total_bytes: number;
  stored_bytes?: number;
  partial?: boolean;
  items?: Array<PersonaOffloadOffloadItem>;
  more?: PersonaOffloadOffloadMore;
};
export type PersonaOffloadOffloadRunParams = {
  contribution: PersonaManifestID;
  locale: string;
  machine: PersonaProtocolUIMachine;
  action: PersonaOffloadOffloadAction;
  paths?: Array<string>;
  items?: Array<string>;
  dry_run?: boolean;
  install?: boolean;
  request_id: string;
};
export type PersonaOffloadOffloadRunItem = {
  path?: string;
  id?: string;
  ok?: boolean;
  reason?: string;
  refusal?: string;
  bytes?: number;
};
export type PersonaOffloadOffloadRunResult = {
  status: PersonaOffloadOffloadRunStatus;
  job?: string;
  tool?: PersonaOffloadOffloadTool;
  items?: Array<PersonaOffloadOffloadRunItem>;
};
export type PersonaOffloadOffloadJobParams = {
  contribution: PersonaManifestID;
  locale: string;
  machine: PersonaProtocolUIMachine;
  job: string;
};
export type PersonaOffloadOffloadJobItem = {
  path?: string;
  id?: string;
  status: PersonaOffloadOffloadJobItemStatus;
  error?: string;
  bytes?: number;
};
export type PersonaOffloadOffloadJob = {
  state: PersonaOffloadOffloadJobState;
  phase?: PersonaOffloadOffloadPhase;
  done_bytes: number;
  total_bytes: number;
  freed_bytes?: number;
  error?: string;
  items?: Array<PersonaOffloadOffloadJobItem>;
};
export type PersonaOffloadOffloadProvider = {
  extension: string;
  id: string;
  name: string;
  kinds: Array<PersonaManifestDiskOffloadKind>;
  restore: boolean;
};
export type PersonaOffloadOffloadProviders = { providers: Array<PersonaOffloadOffloadProvider> };
export type PersonaOffloadOffloadRunRequest = {
  machine: string;
  action: PersonaOffloadOffloadAction;
  paths?: Array<string>;
  items?: Array<string>;
  dry_run?: boolean;
  confirm?: boolean;
  install?: boolean;
};
export type PersonaOffloadOffloadStarted = { job: string };
export type PersonaOffloadOffloadError = {
  error: string;
  code: string;
  tool?: PersonaOffloadOffloadTool;
  detail?: string;
  items?: Array<PersonaOffloadOffloadRunItem>;
};
export type PersonaCloudCloudAccountID = string;
export type PersonaCloudCloudInstanceID = string;
export type PersonaCloudCloudSnapshotID = string;
export type PersonaCloudCloudRequestID = string;
export type PersonaCloudCloudMachineID = string;
export type PersonaCloudCloudProviderID = string;
export type PersonaCloudCloudCustomActionID = string;
export type PersonaCloudCloudMessage = string;
export type PersonaCloudCloudErrorCode =
  | "not_found"
  | "not_signed_in"
  | "unsupported"
  | "invalid_state"
  | "rate_limited"
  | "capacity"
  | "refused"
  | "failed";
export type PersonaCloudCloudInstanceState =
  | "running"
  | "stopped"
  | "starting"
  | "stopping"
  | "rebooting"
  | "preempted"
  | "terminated"
  | "unknown";
export type PersonaCloudCloudActionKind =
  | "start"
  | "stop"
  | "reboot"
  | "hard_reset"
  | "force_stop"
  | "sync_ip"
  | "snapshot_list"
  | "snapshot_create"
  | "console"
  | "custom";
export type PersonaCloudCloudActionStatus = "done" | "accepted" | "refused";
export type PersonaCloudCloudSnapshotState = "creating" | "ready" | "failed" | "deleting";
export type PersonaCloudCloudInstanceRef = {
  account: PersonaCloudCloudAccountID;
  id: PersonaCloudCloudInstanceID;
};
export type PersonaCloudCloudSpec = {
  size?: string;
  cpu?: number;
  memory_mb?: number;
  disk_gb?: number;
  arch?: string;
  os?: string;
};
export type PersonaCloudCloudLifecycle = {
  spot?: boolean;
  expires_at?: string;
  renews_at?: string;
  keepalive_at?: string;
  auto_renew?: boolean;
};
export type PersonaCloudCloudInstance = {
  account: PersonaCloudCloudAccountID;
  id: PersonaCloudCloudInstanceID;
  display_name?: string;
  state: PersonaCloudCloudInstanceState;
  state_detail?: string;
  region?: string;
  zone?: string;
  public_ips?: Array<string>;
  private_ips?: Array<string>;
  spec?: PersonaCloudCloudSpec;
  lifecycle?: PersonaCloudCloudLifecycle;
  console_url?: string;
  actions?: Array<PersonaCloudCloudActionKind>;
  custom_actions?: Array<PersonaCloudCloudCustomActionID>;
  observed_at?: string;
};
export type PersonaCloudCloudInstancesParams = {
  contribution: PersonaManifestID;
  locale: string;
  refresh?: boolean;
};
export type PersonaCloudCloudInstanceList = {
  instances?: Array<PersonaCloudCloudInstance>;
  partial?: boolean;
  detail?: string;
};
export type PersonaCloudCloudInstanceParams = {
  contribution: PersonaManifestID;
  locale: string;
  instance: PersonaCloudCloudInstanceRef;
  refresh?: boolean;
};
export type PersonaCloudCloudActionParams = {
  contribution: PersonaManifestID;
  locale: string;
  instance: PersonaCloudCloudInstanceRef;
  action: PersonaCloudCloudActionKind;
  custom?: PersonaCloudCloudCustomActionID;
  name?: string;
  request_id: PersonaCloudCloudRequestID;
};
export type PersonaCloudCloudSnapshot = {
  id: PersonaCloudCloudSnapshotID;
  name?: string;
  state: PersonaCloudCloudSnapshotState;
  created_at?: string;
  size_gb?: number;
};
export type PersonaCloudCloudActionResult = {
  status: PersonaCloudCloudActionStatus;
  instance?: PersonaCloudCloudInstance;
  snapshot?: PersonaCloudCloudSnapshot;
  url?: string;
  expires_at?: string;
  message?: string;
};
export type PersonaCloudCloudSnapshotsParams = {
  contribution: PersonaManifestID;
  locale: string;
  instance: PersonaCloudCloudInstanceRef;
};
export type PersonaCloudCloudSnapshotList = { snapshots?: Array<PersonaCloudCloudSnapshot> };
export type PersonaCloudCloudProvider = {
  extension: string;
  id: PersonaCloudCloudProviderID;
  name: string;
  vendor: string;
};
export type PersonaCloudCloudProviders = { providers: Array<PersonaCloudCloudProvider> };
export type PersonaCloudCloudHostAction = {
  action: PersonaCloudCloudActionKind;
  id?: PersonaCloudCloudCustomActionID;
  title?: string;
  safety: PersonaManifestCloudSafety;
  confirm_text?: string;
};
export type PersonaCloudCloudHost = {
  extension: string;
  provider: PersonaCloudCloudProviderID;
  provider_name: string;
  vendor: string;
  instance: PersonaCloudCloudInstance;
  actions: Array<PersonaCloudCloudHostAction>;
  machine_id?: PersonaCloudCloudMachineID;
};
export type PersonaCloudCloudProviderProblem = {
  extension: string;
  provider: PersonaCloudCloudProviderID;
  provider_name: string;
  code: string;
  error: PersonaCloudCloudMessage;
};
export type PersonaCloudCloudHosts = {
  hosts: Array<PersonaCloudCloudHost>;
  problems: Array<PersonaCloudCloudProviderProblem>;
  partial?: boolean;
};
export type PersonaCloudCloudBinding = {
  machine_id: PersonaCloudCloudMachineID;
  extension: string;
  provider: PersonaCloudCloudProviderID;
  account: PersonaCloudCloudAccountID;
  instance: PersonaCloudCloudInstanceID;
  bound_at: string;
  provider_name?: string;
  vendor?: string;
  display_name?: string;
  state?: PersonaCloudCloudInstanceState;
  public_ip?: string;
  seen_at?: string;
};
export type PersonaCloudCloudBindings = { bindings: Array<PersonaCloudCloudBinding> };
export type PersonaCloudCloudBindRequest = {
  extension: string;
  provider: PersonaCloudCloudProviderID;
  account: PersonaCloudCloudAccountID;
  instance: PersonaCloudCloudInstanceID;
};
export type PersonaCloudCloudRecoveryPhase = "starting" | "reconnecting" | "done" | "failed";
export type PersonaCloudCloudRecovery = {
  phase: PersonaCloudCloudRecoveryPhase;
  started_at: string;
  error?: PersonaCloudCloudMessage;
  ip_changed?: boolean;
};
export type PersonaCloudCloudMachine = {
  bound: boolean;
  binding?: PersonaCloudCloudBinding;
  host?: PersonaCloudCloudHost;
  problem?: PersonaCloudCloudProviderProblem;
  recovery?: PersonaCloudCloudRecovery;
};
export type PersonaCloudCloudActionRequest = {
  action: PersonaCloudCloudActionKind;
  id?: PersonaCloudCloudCustomActionID;
  confirm?: boolean;
  acknowledge?: string;
  name?: string;
  reconnect?: boolean;
};
export type PersonaCloudCloudActionOutcome = {
  status: PersonaCloudCloudActionStatus;
  host?: PersonaCloudCloudHost;
  snapshot?: PersonaCloudCloudSnapshot;
  url?: string;
  expires_at?: string;
  message?: string;
  recovery?: PersonaCloudCloudRecovery;
};
export type PersonaCloudCloudSnapshots = { snapshots: Array<PersonaCloudCloudSnapshot> };
export type PersonaCloudCloudAuditEntry = {
  at: string;
  extension: string;
  event: string;
  actor: string;
  machine_id?: PersonaCloudCloudMachineID;
  provider?: PersonaCloudCloudProviderID;
  instance?: PersonaCloudCloudInstanceID;
  action?: string;
  safety?: string;
  outcome?: string;
};
export type PersonaCloudCloudAudit = { audit: Array<PersonaCloudCloudAuditEntry> };
export type PersonaCloudCloudError = {
  error: PersonaCloudCloudMessage;
  code: string;
  safety?: PersonaManifestCloudSafety;
  detail?: string;
  machine_id?: PersonaCloudCloudMachineID;
};
export type PersonaCode_intelligenceCodeIntelMachineID = string;
export type PersonaCode_intelligenceCodeIntelSymbolKind = string;
export type PersonaCode_intelligenceCodeIntelLanguageStatus = "ok" | "missing" | "disabled";
export type PersonaCode_intelligenceCodeIntelErrorCode =
  | "invalid"
  | "not_found"
  | "forbidden"
  | "unsupported"
  | "stale"
  | "machine_offline"
  | "unavailable";
export type PersonaCode_intelligenceCodeIntelStaleData = { revision: string };
export type PersonaCode_intelligenceCodeIntelLanguage = {
  lang: string;
  status: PersonaCode_intelligenceCodeIntelLanguageStatus;
  binary?: string;
};
export type PersonaCode_intelligenceCodeIntelStatusParams = {
  contribution: PersonaManifestCodeIntelligenceContributionID;
  machine: PersonaCode_intelligenceCodeIntelMachineID;
  ui_lang?: string;
};
export type PersonaCode_intelligenceCodeIntelStatusResult = {
  available: boolean;
  languages?: Array<PersonaCode_intelligenceCodeIntelLanguage>;
  roots?: Array<string>;
};
export type PersonaCode_intelligenceCodeIntelPositionParams = {
  contribution: PersonaManifestCodeIntelligenceContributionID;
  machine: PersonaCode_intelligenceCodeIntelMachineID;
  path: string;
  repo?: string;
  line: number;
  col: number;
  revision?: string;
  ui_lang?: string;
};
export type PersonaCode_intelligenceCodeIntelFileParams = {
  contribution: PersonaManifestCodeIntelligenceContributionID;
  machine: PersonaCode_intelligenceCodeIntelMachineID;
  path: string;
  repo?: string;
  revision?: string;
  ui_lang?: string;
};
export type PersonaCode_intelligenceCodeIntelLocation = {
  path: string;
  repo?: string;
  rel?: string;
  line: number;
  col: number;
  preview?: string;
};
export type PersonaCode_intelligenceCodeIntelLocationsResult = {
  locations: Array<PersonaCode_intelligenceCodeIntelLocation>;
  word?: string;
  no_server?: string;
  warming?: boolean;
};
export type PersonaCode_intelligenceCodeIntelHoverResult = {
  text: string;
  markdown?: boolean;
  word?: string;
  no_server?: string;
  warming?: boolean;
};
export type PersonaCode_intelligenceCodeIntelSymbol = {
  name: string;
  kind: PersonaCode_intelligenceCodeIntelSymbolKind;
  detail?: string;
  container?: string;
  line: number;
  col: number;
  depth: number;
};
export type PersonaCode_intelligenceCodeIntelSymbolsResult = {
  symbols: Array<PersonaCode_intelligenceCodeIntelSymbol>;
  no_server?: string;
  warming?: boolean;
};
export type PersonaCode_intelligenceCodeIntelUnavailableReason =
  | "no_provider"
  | "not_on_machine"
  | "offline"
  | "failed";
export type PersonaCode_intelligenceCodeIntelState = {
  available: boolean;
  reason?: PersonaCode_intelligenceCodeIntelUnavailableReason;
  extension?: string;
  contribution?: PersonaManifestCodeIntelligenceContributionID;
  name?: string;
  capabilities?: Array<PersonaManifestCodeIntelCapability>;
  languages?: Array<PersonaCode_intelligenceCodeIntelLanguage>;
  roots?: Array<string>;
};
export type PersonaCode_intelligenceCodeIntelQuery = {
  path: string;
  repo?: string;
  line: number;
  col: number;
  revision?: string;
};
export type PersonaCode_intelligenceCodeIntelFileQuery = {
  path: string;
  repo?: string;
  revision?: string;
};
export type PersonaCode_intelligenceCodeIntelRouteErrorCode =
  | "invalid"
  | "code_intel_unavailable"
  | "code_intel_not_on_machine"
  | "code_intel_machine_offline"
  | "code_intel_forbidden"
  | "code_intel_not_found"
  | "code_intel_unsupported"
  | "code_intel_stale"
  | "code_intel_timeout"
  | "code_intel_failed";
export type PersonaCode_intelligenceCodeIntelError = {
  message: string;
  code: PersonaCode_intelligenceCodeIntelRouteErrorCode;
  revision?: string;
};
export const PersonaViewToneSchema: z.ZodType<PersonaViewTone> = z.union([
  z.literal("neutral"),
  z.literal("positive"),
  z.literal("caution"),
  z.literal("danger"),
]) as z.ZodType<PersonaViewTone>;
export const PersonaViewTextStyleSchema: z.ZodType<PersonaViewTextStyle> = z.union([
  z.literal("body"),
  z.literal("secondary"),
  z.literal("caption"),
  z.literal("code"),
  z.literal("title"),
  z.literal("headline"),
]) as z.ZodType<PersonaViewTextStyle>;
export const PersonaViewProgressStyleSchema: z.ZodType<PersonaViewProgressStyle> = z.union([
  z.literal("bar"),
  z.literal("ring"),
]) as z.ZodType<PersonaViewProgressStyle>;
export const PersonaViewFieldKindSchema: z.ZodType<PersonaViewFieldKind> = z.union([
  z.literal("text"),
  z.literal("secret"),
  z.literal("number"),
  z.literal("toggle"),
  z.literal("choice"),
  z.literal("date"),
  z.literal("time"),
  z.literal("datetime"),
  z.literal("multichoice"),
  z.literal("multiline"),
]) as z.ZodType<PersonaViewFieldKind>;
export const PersonaViewChartKindSchema: z.ZodType<PersonaViewChartKind> = z.union([
  z.literal("bar"),
  z.literal("line"),
  z.literal("area"),
  z.literal("candlestick"),
  z.literal("donut"),
  z.literal("pie"),
]) as z.ZodType<PersonaViewChartKind>;
export const PersonaViewCandleRisingSchema: z.ZodType<PersonaViewCandleRising> = z.union([
  z.literal("green"),
  z.literal("red"),
]) as z.ZodType<PersonaViewCandleRising>;
export const PersonaViewColorSchema: z.ZodType<PersonaViewColor> = z.union([
  z.literal("red"),
  z.literal("orange"),
  z.literal("amber"),
  z.literal("yellow"),
  z.literal("green"),
  z.literal("teal"),
  z.literal("blue"),
  z.literal("indigo"),
  z.literal("purple"),
  z.literal("pink"),
  z.literal("gray"),
]) as z.ZodType<PersonaViewColor>;
export const PersonaViewButtonRoleSchema: z.ZodType<PersonaViewButtonRole> = z.union([
  z.literal("normal"),
  z.literal("destructive"),
]) as z.ZodType<PersonaViewButtonRole>;
export const PersonaViewPlacementSchema: z.ZodType<PersonaViewPlacement> = z.union([
  z.literal("plugin_page"),
  z.literal("launcher_section"),
  z.literal("nav_page"),
  z.literal("overview_card"),
  z.literal("machine_section"),
  z.literal("inbox_item"),
  z.literal("extension_page"),
  z.literal("widget"),
  z.literal("capsule_card"),
]) as z.ZodType<PersonaViewPlacement>;
export const PersonaViewSizeSchema: z.ZodType<PersonaViewSize> = z.union([
  z.literal("compact"),
  z.literal("full"),
  z.literal("small"),
  z.literal("medium"),
  z.literal("large"),
  z.literal("accessory_circular"),
  z.literal("accessory_rectangular"),
  z.literal("accessory_inline"),
]) as z.ZodType<PersonaViewSize>;
export const PersonaViewWidgetFamilySchema: z.ZodType<PersonaViewWidgetFamily> = z.union([
  z.literal("small"),
  z.literal("medium"),
  z.literal("large"),
  z.literal("accessory_circular"),
  z.literal("accessory_rectangular"),
  z.literal("accessory_inline"),
]) as z.ZodType<PersonaViewWidgetFamily>;
export const PersonaViewPlatformSchema: z.ZodType<PersonaViewPlatform> = z.union([
  z.literal("ios"),
  z.literal("mac"),
  z.literal("android"),
  z.literal("web"),
]) as z.ZodType<PersonaViewPlatform>;
export const PersonaViewNavIconSchema: z.ZodType<PersonaViewNavIcon> = z.union([
  z.literal("plugin"),
  z.literal("chart"),
  z.literal("gauge"),
  z.literal("list"),
  z.literal("bell"),
  z.literal("doc"),
  z.literal("calendar"),
  z.literal("money"),
  z.literal("extension"),
  z.literal("person"),
  z.literal("chat"),
  z.literal("mail"),
  z.literal("link"),
  z.literal("folder"),
  z.literal("star"),
  z.literal("check"),
  z.literal("warning"),
  z.literal("clock"),
  z.literal("tag"),
  z.literal("search"),
  z.literal("settings"),
  z.literal("branch"),
  z.literal("commit"),
  z.literal("code"),
  z.literal("pull_request"),
  z.literal("merge"),
  z.literal("file"),
  z.literal("home"),
  z.literal("sofa"),
  z.literal("light"),
  z.literal("power"),
  z.literal("fan"),
  z.literal("thermometer"),
  z.literal("droplet"),
  z.literal("lock"),
  z.literal("unlock"),
  z.literal("door"),
  z.literal("window"),
  z.literal("camera"),
  z.literal("video"),
  z.literal("play"),
  z.literal("pause"),
  z.literal("stop"),
  z.literal("speaker"),
  z.literal("music"),
  z.literal("tv"),
  z.literal("plug"),
  z.literal("battery"),
  z.literal("bolt"),
  z.literal("sun"),
  z.literal("moon"),
  z.literal("cloud"),
  z.literal("rain"),
  z.literal("snow"),
  z.literal("wind"),
  z.literal("leaf"),
  z.literal("car"),
  z.literal("location"),
  z.literal("robot"),
  z.literal("wifi"),
  z.literal("shield"),
  z.literal("trend_up"),
  z.literal("trend_down"),
  z.literal("wallet"),
  z.literal("bank"),
  z.literal("heart"),
  z.literal("plus"),
  z.literal("minus"),
  z.literal("trash"),
  z.literal("edit"),
  z.literal("refresh"),
  z.literal("share"),
  z.literal("info"),
]) as z.ZodType<PersonaViewNavIcon>;
export const PersonaViewViewSchema: z.ZodType<PersonaViewView> = z
  .object({
    title: z.string().max(2000).optional(),
    sections: z.array(z.lazy(() => PersonaViewSectionSchema)),
    state: z.string().optional(),
    refresh_after: z.number().int().min(0).max(86400).optional(),
    search: z.lazy(() => PersonaViewSearchSchema).optional(),
    filter: z.lazy(() => PersonaViewFilterSchema).optional(),
    tabs: z.lazy(() => PersonaViewTabsSchema).optional(),
    layout: z.lazy(() => PersonaViewLayoutSchema).optional(),
    review: z.lazy(() => PersonaViewReviewSchema).optional(),
    fallback: z.string().min(1).max(2000).optional(),
    pages: z
      .object({})
      .catchall(z.lazy(() => PersonaViewViewSchema))
      .optional(),
    model: z.lazy(() => PersonaViewDataModelSchema).optional(),
    display_mode: z.lazy(() => PersonaViewViewDisplayModeSchema).optional(),
    counts: z
      .array(z.lazy(() => PersonaViewViewCountSchema))
      .max(4)
      .optional(),
    entry_count: z.number().int().min(0).max(999).optional(),
    needs_look: z.boolean().optional(),
  })
  .passthrough() as z.ZodType<PersonaViewView>;
export const PersonaViewSectionSchema: z.ZodType<PersonaViewSection> = z
  .object({
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().min(1).max(128).optional(),
    title: z.string().max(2000).optional(),
    footer: z.string().max(2000).optional(),
    items: z.array(z.lazy(() => PersonaViewComponentSchema)),
    more: z.lazy(() => PersonaViewMoreSchema).optional(),
    pane: z.lazy(() => PersonaViewPaneSchema).optional(),
    span: z.lazy(() => PersonaViewSectionSpanSchema).optional(),
    icon: z.lazy(() => PersonaViewNavIconSchema).optional(),
    icon_color: z.lazy(() => PersonaViewColorSchema).optional(),
    link: z.lazy(() => PersonaViewSectionLinkSchema).optional(),
    columns: z.number().int().min(1).max(3).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewSection>;
export const PersonaViewComponentSchema: z.ZodType<PersonaViewComponent> = z
  .union([
    z.lazy(() => PersonaViewTextComponentSchema),
    z.lazy(() => PersonaViewMetricComponentSchema),
    z.lazy(() => PersonaViewProgressComponentSchema),
    z.lazy(() => PersonaViewRowComponentSchema),
    z.lazy(() => PersonaViewButtonComponentSchema),
    z.lazy(() => PersonaViewLinkComponentSchema),
    z.lazy(() => PersonaViewFieldComponentSchema),
    z.lazy(() => PersonaViewDividerComponentSchema),
    z.lazy(() => PersonaViewChartComponentSchema),
    z.lazy(() => PersonaViewStatGridComponentSchema),
    z.lazy(() => PersonaViewSegmentedComponentSchema),
    z.lazy(() => PersonaViewMarkdownComponentSchema),
    z.lazy(() => PersonaViewTableComponentSchema),
    z.lazy(() => PersonaViewEmptyComponentSchema),
    z.lazy(() => PersonaViewLoadingComponentSchema),
    z.lazy(() => PersonaViewHtmlComponentSchema),
    z.lazy(() => PersonaViewHeaderComponentSchema),
    z.lazy(() => PersonaViewBreadcrumbComponentSchema),
    z.lazy(() => PersonaViewFileTreeComponentSchema),
    z.lazy(() => PersonaViewCodeComponentSchema),
    z.lazy(() => PersonaViewDiffComponentSchema),
    z.lazy(() => PersonaViewCommentThreadComponentSchema),
    z.lazy(() => PersonaViewComposerComponentSchema),
    z.lazy(() => PersonaViewImageComponentSchema),
    z.lazy(() => PersonaViewGridComponentSchema),
    z.lazy(() => PersonaViewCarouselComponentSchema),
    z.lazy(() => PersonaViewGraphComponentSchema),
    z.lazy(() => PersonaViewSceneComponentSchema),
    z.lazy(() => PersonaViewMapComponentSchema),
    z.lazy(() => PersonaViewCellStripComponentSchema),
    z.lazy(() => PersonaViewMatrixGridComponentSchema),
    z.lazy(() => PersonaViewDiagramComponentSchema),
    z.lazy(() => PersonaViewFormulaComponentSchema),
    z.lazy(() => PersonaViewControlBarComponentSchema),
  ])
  .refine(
    (v) =>
      [
        z.lazy(() => PersonaViewTextComponentSchema),
        z.lazy(() => PersonaViewMetricComponentSchema),
        z.lazy(() => PersonaViewProgressComponentSchema),
        z.lazy(() => PersonaViewRowComponentSchema),
        z.lazy(() => PersonaViewButtonComponentSchema),
        z.lazy(() => PersonaViewLinkComponentSchema),
        z.lazy(() => PersonaViewFieldComponentSchema),
        z.lazy(() => PersonaViewDividerComponentSchema),
        z.lazy(() => PersonaViewChartComponentSchema),
        z.lazy(() => PersonaViewStatGridComponentSchema),
        z.lazy(() => PersonaViewSegmentedComponentSchema),
        z.lazy(() => PersonaViewMarkdownComponentSchema),
        z.lazy(() => PersonaViewTableComponentSchema),
        z.lazy(() => PersonaViewEmptyComponentSchema),
        z.lazy(() => PersonaViewLoadingComponentSchema),
        z.lazy(() => PersonaViewHtmlComponentSchema),
        z.lazy(() => PersonaViewHeaderComponentSchema),
        z.lazy(() => PersonaViewBreadcrumbComponentSchema),
        z.lazy(() => PersonaViewFileTreeComponentSchema),
        z.lazy(() => PersonaViewCodeComponentSchema),
        z.lazy(() => PersonaViewDiffComponentSchema),
        z.lazy(() => PersonaViewCommentThreadComponentSchema),
        z.lazy(() => PersonaViewComposerComponentSchema),
        z.lazy(() => PersonaViewImageComponentSchema),
        z.lazy(() => PersonaViewGridComponentSchema),
        z.lazy(() => PersonaViewCarouselComponentSchema),
        z.lazy(() => PersonaViewGraphComponentSchema),
        z.lazy(() => PersonaViewSceneComponentSchema),
        z.lazy(() => PersonaViewMapComponentSchema),
        z.lazy(() => PersonaViewCellStripComponentSchema),
        z.lazy(() => PersonaViewMatrixGridComponentSchema),
        z.lazy(() => PersonaViewDiagramComponentSchema),
        z.lazy(() => PersonaViewFormulaComponentSchema),
        z.lazy(() => PersonaViewControlBarComponentSchema),
      ].filter((s) => s.safeParse(v).success).length === 1,
  ) as z.ZodType<PersonaViewComponent>;
export const PersonaViewTextComponentSchema: z.ZodType<PersonaViewTextComponent> = z
  .object({
    type: z.literal("text"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    text: z.lazy(() => PersonaViewBindableStringSchema),
    style: z.lazy(() => PersonaViewTextStyleSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewTextComponent>;
export const PersonaViewMetricComponentSchema: z.ZodType<PersonaViewMetricComponent> = z
  .object({
    type: z.literal("metric"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    label: z.lazy(() => PersonaViewBindableStringSchema),
    value: z.lazy(() => PersonaViewBindableStringSchema),
    detail: z.lazy(() => PersonaViewBindableStringSchema).optional(),
    tone: z.lazy(() => PersonaViewBindableToneSchema).optional(),
    icon: z.lazy(() => PersonaViewNavIconSchema).optional(),
    icon_color: z.lazy(() => PersonaViewBindableColorSchema).optional(),
    spark: z.lazy(() => PersonaViewSparkSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewMetricComponent>;
export const PersonaViewProgressComponentSchema: z.ZodType<PersonaViewProgressComponent> = z
  .object({
    type: z.literal("progress"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    label: z.lazy(() => PersonaViewBindableStringSchema),
    ratio: z.lazy(() => PersonaViewBindableNumberSchema),
    style: z.lazy(() => PersonaViewProgressStyleSchema).optional(),
    detail: z.lazy(() => PersonaViewBindableStringSchema).optional(),
    tone: z.lazy(() => PersonaViewBindableToneSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewProgressComponent>;
export const PersonaViewRowComponentSchema: z.ZodType<PersonaViewRowComponent> = z
  .object({
    type: z.literal("row"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    title: z.lazy(() => PersonaViewBindableStringSchema),
    subtitle: z.lazy(() => PersonaViewBindableStringSchema).optional(),
    value: z.lazy(() => PersonaViewBindableStringSchema).optional(),
    badge: z.lazy(() => PersonaViewBadgeSchema).optional(),
    action: z.lazy(() => PersonaViewActionSchema).optional(),
    icon: z.lazy(() => PersonaViewNavIconSchema).optional(),
    avatar: z.lazy(() => PersonaViewAvatarSchema).optional(),
    thumbnail: z.lazy(() => PersonaViewThumbnailSchema).optional(),
    icon_color: z.lazy(() => PersonaViewColorSchema).optional(),
    control: z.lazy(() => PersonaViewRowControlSchema).optional(),
    actions: z
      .array(z.lazy(() => PersonaViewRowActionSchema))
      .min(1)
      .max(4)
      .optional(),
    spark: z.lazy(() => PersonaViewSparkSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewRowComponent>;
export const PersonaViewButtonComponentSchema: z.ZodType<PersonaViewButtonComponent> = z
  .object({
    type: z.literal("button"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    title: z.string().min(1).max(2000),
    action: z.lazy(() => PersonaViewActionSchema),
    role: z.lazy(() => PersonaViewButtonRoleSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewButtonComponent>;
export const PersonaViewLinkComponentSchema: z.ZodType<PersonaViewLinkComponent> = z
  .object({
    type: z.literal("link"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    title: z.string().min(1).max(2000),
    url: z.string().regex(new RegExp("^https://[^/?#]+")),
  })
  .passthrough() as z.ZodType<PersonaViewLinkComponent>;
export const PersonaViewFieldComponentSchema: z.ZodType<PersonaViewFieldComponent> = z
  .object({
    type: z.literal("field"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    name: z.string().min(1),
    label: z.string().min(1).max(2000),
    kind: z.lazy(() => PersonaViewFieldKindSchema),
    value: z.string().max(2000).optional(),
    choices: z.array(z.lazy(() => PersonaViewChoiceSchema)).optional(),
    placeholder: z.string().max(2000).optional(),
    earliest: z.string().max(40).optional(),
    latest: z.string().max(40).optional(),
    detail: z.string().max(2000).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewFieldComponent>;
export const PersonaViewDividerComponentSchema: z.ZodType<PersonaViewDividerComponent> = z
  .object({
    type: z.literal("divider"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewDividerComponent>;
export const PersonaViewChartComponentSchema: z.ZodType<PersonaViewChartComponent> = z
  .object({
    type: z.literal("chart"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    kind: z.lazy(() => PersonaViewChartKindSchema),
    series: z
      .array(z.lazy(() => PersonaViewChartSeriesSchema))
      .min(1)
      .max(4),
    title: z.string().max(2000).optional(),
    unit: z.string().max(2000).optional(),
    stacked: z.boolean().optional(),
    detail: z.string().max(2000).optional(),
    center: z.string().max(20).optional(),
    rising: z.lazy(() => PersonaViewCandleRisingSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewChartComponent>;
export const PersonaViewStatGridComponentSchema: z.ZodType<PersonaViewStatGridComponent> = z
  .object({
    type: z.literal("stat_grid"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    stats: z
      .array(z.lazy(() => PersonaViewStatSchema))
      .min(1)
      .max(6),
  })
  .passthrough() as z.ZodType<PersonaViewStatGridComponent>;
export const PersonaViewSegmentedComponentSchema: z.ZodType<PersonaViewSegmentedComponent> = z
  .object({
    type: z.literal("segmented"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    name: z.string().min(1),
    choices: z
      .array(z.lazy(() => PersonaViewChoiceSchema))
      .min(2)
      .max(5),
    value: z.string(),
    action: z.lazy(() => PersonaViewActionSchema),
  })
  .passthrough() as z.ZodType<PersonaViewSegmentedComponent>;
export const PersonaViewMarkdownComponentSchema: z.ZodType<PersonaViewMarkdownComponent> = z
  .object({
    type: z.literal("markdown"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    text: z.string().min(1).max(20000),
  })
  .passthrough() as z.ZodType<PersonaViewMarkdownComponent>;
export const PersonaViewTableComponentSchema: z.ZodType<PersonaViewTableComponent> = z
  .object({
    type: z.literal("table"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    columns: z
      .array(z.lazy(() => PersonaViewTableColumnSchema))
      .min(1)
      .max(8),
    rows: z.array(z.array(z.string().max(2000)).max(8)).max(100),
    caption: z.string().max(2000).optional(),
    sortable: z.boolean().optional(),
    cell_styles: z
      .array(z.lazy(() => PersonaViewTableCellStyleSchema))
      .max(200)
      .optional(),
  })
  .passthrough() as z.ZodType<PersonaViewTableComponent>;
export const PersonaViewTableCellStyleSchema: z.ZodType<PersonaViewTableCellStyle> = z
  .object({
    row: z.number().int().min(0).max(99),
    col: z.number().int().min(0).max(7),
    tone: z.lazy(() => PersonaViewToneSchema).optional(),
    badge: z.lazy(() => PersonaViewBadgeSchema).optional(),
  })
  .strict() as z.ZodType<PersonaViewTableCellStyle>;
export const PersonaViewEmptyComponentSchema: z.ZodType<PersonaViewEmptyComponent> = z
  .object({
    type: z.literal("empty"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    title: z.string().min(1).max(2000),
    detail: z.string().max(2000).optional(),
    icon: z.lazy(() => PersonaViewNavIconSchema).optional(),
    button: z.lazy(() => PersonaViewEmptyButtonSchema).optional(),
    icon_color: z.lazy(() => PersonaViewColorSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewEmptyComponent>;
export const PersonaViewLoadingComponentSchema: z.ZodType<PersonaViewLoadingComponent> = z
  .object({
    type: z.literal("loading"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    title: z.string().max(2000).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewLoadingComponent>;
export const PersonaViewHtmlComponentSchema: z.ZodType<PersonaViewHtmlComponent> = z
  .object({
    type: z.literal("html"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    html: z.string().min(1).max(65536),
    height: z.number().int().min(160).max(640).optional(),
    title: z.string().max(2000).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewHtmlComponent>;
export const PersonaViewHeaderComponentSchema: z.ZodType<PersonaViewHeaderComponent> = z
  .object({
    type: z.literal("header"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    title: z.string().min(1).max(2000),
    subtitle: z.string().max(2000).optional(),
    badges: z
      .array(z.lazy(() => PersonaViewBadgeSchema))
      .max(4)
      .optional(),
    facts: z
      .array(z.lazy(() => PersonaViewFactSchema))
      .max(8)
      .optional(),
    avatar: z.lazy(() => PersonaViewAvatarSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewHeaderComponent>;
export const PersonaViewBreadcrumbComponentSchema: z.ZodType<PersonaViewBreadcrumbComponent> = z
  .object({
    type: z.literal("breadcrumb"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    crumbs: z
      .array(z.lazy(() => PersonaViewCrumbSchema))
      .min(1)
      .max(20),
  })
  .passthrough() as z.ZodType<PersonaViewBreadcrumbComponent>;
export const PersonaViewFileTreeComponentSchema: z.ZodType<PersonaViewFileTreeComponent> = z
  .object({
    type: z.literal("file_tree"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    entries: z.array(z.lazy(() => PersonaViewTreeEntrySchema)).max(3000),
    selected: z.string().max(4096).optional(),
    action: z.lazy(() => PersonaViewActionSchema).optional(),
    expand: z.lazy(() => PersonaViewActionSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewFileTreeComponent>;
export const PersonaViewCodeComponentSchema: z.ZodType<PersonaViewCodeComponent> = z
  .object({
    type: z.literal("code"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    path: z.string().max(4096).optional(),
    language: z.string().max(64).optional(),
    text: z.string().max(200000),
    start_line: z.number().int().min(1).optional(),
    highlight: z.lazy(() => PersonaViewLineRangeSchema).optional(),
    truncated: z.boolean().optional(),
    load: z.lazy(() => PersonaViewActionSchema).optional(),
    line_url: z.string().max(4096).optional(),
    navigate: z.lazy(() => PersonaViewActionSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewCodeComponent>;
export const PersonaViewDiffComponentSchema: z.ZodType<PersonaViewDiffComponent> = z
  .object({
    type: z.literal("diff"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    path: z.string().min(1).max(4096),
    old_path: z.string().max(4096).optional(),
    status: z.lazy(() => PersonaViewFileStatusSchema).optional(),
    language: z.string().max(64).optional(),
    additions: z.number().int().min(0).optional(),
    deletions: z.number().int().min(0).optional(),
    binary: z.boolean().optional(),
    collapsed: z.boolean().optional(),
    hunks: z
      .array(z.lazy(() => PersonaViewHunkSchema))
      .max(2000)
      .optional(),
    threads: z
      .array(z.lazy(() => PersonaViewThreadSchema))
      .max(500)
      .optional(),
    load: z.lazy(() => PersonaViewActionSchema).optional(),
    expand: z.lazy(() => PersonaViewActionSchema).optional(),
    comment: z.lazy(() => PersonaViewActionSchema).optional(),
    context: z.lazy(() => PersonaViewActionSchema).optional(),
    viewed: z.boolean().optional(),
    mark_viewed: z.lazy(() => PersonaViewActionSchema).optional(),
    revision: z.string().max(256).optional(),
    generated: z.boolean().optional(),
    similarity: z.number().int().min(0).max(100).optional(),
    draft: z.lazy(() => PersonaViewActionSchema).optional(),
    suggestions: z.boolean().optional(),
  })
  .passthrough() as z.ZodType<PersonaViewDiffComponent>;
export const PersonaViewCommentThreadComponentSchema: z.ZodType<PersonaViewCommentThreadComponent> =
  z
    .object({
      type: z.literal("comment_thread"),
      visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
      key: z.string().max(128).optional(),
      title: z.string().max(2000).optional(),
      comments: z.array(z.lazy(() => PersonaViewCommentSchema)).max(200),
      resolved: z.boolean().optional(),
      reply: z.lazy(() => PersonaViewActionSchema).optional(),
    })
    .passthrough() as z.ZodType<PersonaViewCommentThreadComponent>;
export const PersonaViewComposerComponentSchema: z.ZodType<PersonaViewComposerComponent> = z
  .object({
    type: z.literal("composer"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    name: z.string().min(1),
    placeholder: z.string().max(2000).optional(),
    value: z.string().max(2000).optional(),
    buttons: z
      .array(z.lazy(() => PersonaViewComposerButtonSchema))
      .min(1)
      .max(4),
  })
  .passthrough() as z.ZodType<PersonaViewComposerComponent>;
export const PersonaViewImageComponentSchema: z.ZodType<PersonaViewImageComponent> = z
  .object({
    type: z.literal("image"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    src: z.lazy(() => PersonaViewImageSourceSchema),
    alt: z.string().min(1).max(200),
    caption: z.string().max(2000).optional(),
    aspect: z.lazy(() => PersonaViewImageAspectSchema).optional(),
    fit: z.lazy(() => PersonaViewImageFitSchema).optional(),
    no_zoom: z.boolean().optional(),
  })
  .passthrough() as z.ZodType<PersonaViewImageComponent>;
export const PersonaViewGridComponentSchema: z.ZodType<PersonaViewGridComponent> = z
  .object({
    type: z.literal("grid"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    tiles: z
      .array(z.lazy(() => PersonaViewTileSchema))
      .min(1)
      .max(60),
    max_columns: z.number().int().min(1).max(6).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewGridComponent>;
export const PersonaViewCarouselComponentSchema: z.ZodType<PersonaViewCarouselComponent> = z
  .object({
    type: z.literal("carousel"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    title: z.string().max(2000).optional(),
    tiles: z
      .array(z.lazy(() => PersonaViewTileSchema))
      .min(1)
      .max(20),
    width: z.lazy(() => PersonaViewTileWidthSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewCarouselComponent>;
export const PersonaViewGraphComponentSchema: z.ZodType<PersonaViewGraphComponent> = z
  .object({
    type: z.literal("graph"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    nodes: z
      .array(z.lazy(() => PersonaViewGraphNodeSchema))
      .min(1)
      .max(300),
    edges: z
      .array(z.lazy(() => PersonaViewGraphEdgeSchema))
      .max(600)
      .optional(),
    steps: z
      .array(z.lazy(() => PersonaViewGraphStepSchema))
      .max(20)
      .optional(),
    layout: z.lazy(() => PersonaViewGraphLayoutSchema).optional(),
    direction: z.lazy(() => PersonaViewGraphDirectionSchema).optional(),
    selected: z.string().max(128).optional(),
    folded: z.array(z.string().min(1).max(128)).max(300).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewGraphComponent>;
export const PersonaViewGraphNodeSchema: z.ZodType<PersonaViewGraphNode> = z
  .object({
    id: z.string().min(1).max(128),
    title: z.string().min(1).max(200),
    subtitle: z.string().max(200).optional(),
    badge: z.lazy(() => PersonaViewBadgeSchema).optional(),
    tone: z.lazy(() => PersonaViewToneSchema).optional(),
    color: z.lazy(() => PersonaViewColorSchema).optional(),
    icon: z.lazy(() => PersonaViewNavIconSchema).optional(),
    progress: z.number().min(0).max(1).optional(),
    group: z.string().min(1).max(60).optional(),
    action: z.lazy(() => PersonaViewActionSchema).optional(),
    started_at: z.number().min(0).optional(),
    ended_at: z.number().min(0).optional(),
    facts: z
      .array(z.lazy(() => PersonaViewFactSchema))
      .max(8)
      .optional(),
    detail: z.string().max(2000).optional(),
    links: z
      .array(z.lazy(() => PersonaViewGraphNodeLinkSchema))
      .max(8)
      .optional(),
  })
  .passthrough() as z.ZodType<PersonaViewGraphNode>;
export const PersonaViewGraphNodeLinkSchema: z.ZodType<PersonaViewGraphNodeLink> = z
  .object({
    title: z.string().min(1).max(80),
    url: z.string().min(1).max(2000).regex(new RegExp("^https://[^/?#]+")),
  })
  .strict() as z.ZodType<PersonaViewGraphNodeLink>;
export const PersonaViewGraphEdgeSchema: z.ZodType<PersonaViewGraphEdge> = z
  .object({
    from: z.string().min(1).max(128),
    to: z.string().min(1).max(128),
    label: z.string().max(40).optional(),
    tone: z.lazy(() => PersonaViewToneSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewGraphEdge>;
export const PersonaViewGraphStepEdgeSchema: z.ZodType<PersonaViewGraphStepEdge> = z
  .object({ from: z.string().min(1).max(128), to: z.string().min(1).max(128) })
  .strict() as z.ZodType<PersonaViewGraphStepEdge>;
export const PersonaViewGraphStepSchema: z.ZodType<PersonaViewGraphStep> = z
  .object({
    title: z.string().min(1).max(120),
    detail: z.string().max(500).optional(),
    nodes: z.array(z.string().min(1).max(128)).max(60).optional(),
    edges: z
      .array(z.lazy(() => PersonaViewGraphStepEdgeSchema))
      .max(120)
      .optional(),
  })
  .strict() as z.ZodType<PersonaViewGraphStep>;
export const PersonaViewGraphLayoutSchema: z.ZodType<PersonaViewGraphLayout> = z.union([
  z.literal("tree"),
  z.literal("layered"),
]) as z.ZodType<PersonaViewGraphLayout>;
export const PersonaViewGraphDirectionSchema: z.ZodType<PersonaViewGraphDirection> = z.union([
  z.literal("right"),
  z.literal("down"),
]) as z.ZodType<PersonaViewGraphDirection>;
export const PersonaViewSceneComponentSchema: z.ZodType<PersonaViewSceneComponent> = z
  .object({
    type: z.literal("scene"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    alt: z.string().min(1).max(200),
    caption: z.string().max(2000).optional(),
    poster: z.lazy(() => PersonaViewImageSourceSchema).optional(),
    camera: z.lazy(() => PersonaViewSceneCameraSchema).optional(),
    shapes: z
      .array(z.lazy(() => PersonaViewSceneShapeSchema))
      .min(1)
      .max(500),
    labels: z
      .array(z.lazy(() => PersonaViewSceneLabelSchema))
      .max(32)
      .optional(),
    pins: z
      .array(z.lazy(() => PersonaViewScenePinSchema))
      .max(100)
      .optional(),
  })
  .passthrough() as z.ZodType<PersonaViewSceneComponent>;
export const PersonaViewSceneCameraSchema: z.ZodType<PersonaViewSceneCamera> = z
  .object({
    yaw: z.number().min(-360).max(360).optional(),
    pitch: z.number().min(10).max(90).optional(),
    zoom: z.number().min(0.5).max(4).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewSceneCamera>;
export const PersonaViewSceneShapeSchema: z.ZodType<PersonaViewSceneShape> = z
  .union([
    z.lazy(() => PersonaViewSceneBoxSchema),
    z.lazy(() => PersonaViewSceneCylinderSchema),
    z.lazy(() => PersonaViewScenePrismSchema),
  ])
  .refine(
    (v) =>
      [
        z.lazy(() => PersonaViewSceneBoxSchema),
        z.lazy(() => PersonaViewSceneCylinderSchema),
        z.lazy(() => PersonaViewScenePrismSchema),
      ].filter((s) => s.safeParse(v).success).length === 1,
  ) as z.ZodType<PersonaViewSceneShape>;
export const PersonaViewSceneBoxSchema: z.ZodType<PersonaViewSceneBox> = z
  .object({
    kind: z.literal("box"),
    center: z.array(z.number().min(-500).max(500)).min(2).max(2),
    size: z.array(z.number().min(0.01).max(1000)).min(2).max(2),
    yaw: z.number().min(-360).max(360).optional(),
    round: z.number().min(0).max(500).optional(),
    bottom: z.number().min(-500).max(500),
    top: z.number().min(-500).max(500),
    color: z.lazy(() => PersonaViewSceneColorSchema).optional(),
    material: z.lazy(() => PersonaViewSceneMaterialSchema).optional(),
    wall: z.boolean().optional(),
  })
  .passthrough() as z.ZodType<PersonaViewSceneBox>;
export const PersonaViewSceneCylinderSchema: z.ZodType<PersonaViewSceneCylinder> = z
  .object({
    kind: z.literal("cylinder"),
    center: z.array(z.number().min(-500).max(500)).min(2).max(2),
    radius: z.number().min(0.01).max(500),
    bottom: z.number().min(-500).max(500),
    top: z.number().min(-500).max(500),
    color: z.lazy(() => PersonaViewSceneColorSchema).optional(),
    material: z.lazy(() => PersonaViewSceneMaterialSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewSceneCylinder>;
export const PersonaViewScenePrismSchema: z.ZodType<PersonaViewScenePrism> = z
  .object({
    kind: z.literal("prism"),
    points: z
      .array(z.array(z.number().min(-500).max(500)).min(2).max(2))
      .min(3)
      .max(64),
    bottom: z.number().min(-500).max(500),
    top: z.number().min(-500).max(500),
    color: z.lazy(() => PersonaViewSceneColorSchema).optional(),
    material: z.lazy(() => PersonaViewSceneMaterialSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewScenePrism>;
export const PersonaViewSceneColorSchema: z.ZodType<PersonaViewSceneColor> = z
  .string()
  .regex(new RegExp("^#[0-9A-Fa-f]{6}$")) as z.ZodType<PersonaViewSceneColor>;
export const PersonaViewSceneMaterialSchema: z.ZodType<PersonaViewSceneMaterial> = z.union([
  z.literal("matte"),
  z.literal("glass"),
  z.literal("metal"),
  z.literal("screen"),
  z.literal("tile"),
  z.literal("wood"),
]) as z.ZodType<PersonaViewSceneMaterial>;
export const PersonaViewSceneLabelSchema: z.ZodType<PersonaViewSceneLabel> = z
  .object({
    text: z.string().min(1).max(40),
    at: z.array(z.number().min(-500).max(500)).min(2).max(2),
    height: z.number().min(0).max(500).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewSceneLabel>;
export const PersonaViewScenePinSchema: z.ZodType<PersonaViewScenePin> = z
  .object({
    id: z.string().min(1).max(128),
    at: z.array(z.number().min(-500).max(500)).min(2).max(2),
    height: z.number().min(0).max(500).optional(),
    label: z.string().min(1).max(80),
    state: z.string().max(40).optional(),
    icon: z.lazy(() => PersonaViewNavIconSchema).optional(),
    tone: z.lazy(() => PersonaViewToneSchema).optional(),
    color: z.lazy(() => PersonaViewColorSchema).optional(),
    light: z.lazy(() => PersonaViewSceneLightSchema).optional(),
    action: z.lazy(() => PersonaViewActionSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewScenePin>;
export const PersonaViewSceneLightSchema: z.ZodType<PersonaViewSceneLight> = z
  .object({
    on: z.boolean().optional(),
    warmth: z.lazy(() => PersonaViewSceneWarmthSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewSceneLight>;
export const PersonaViewSceneWarmthSchema: z.ZodType<PersonaViewSceneWarmth> = z.union([
  z.literal("warm"),
  z.literal("cool"),
]) as z.ZodType<PersonaViewSceneWarmth>;
export const PersonaViewMapComponentSchema: z.ZodType<PersonaViewMapComponent> = z
  .object({
    type: z.literal("map"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    title: z.string().max(2000).optional(),
    alt: z.string().min(1).max(500),
    caption: z.string().max(2000).optional(),
    aspect: z.lazy(() => PersonaViewImageAspectSchema).optional(),
    viewport: z.lazy(() => PersonaViewMapViewportSchema).optional(),
    markers: z
      .array(z.lazy(() => PersonaViewMapMarkerSchema))
      .max(100)
      .optional(),
    routes: z
      .array(z.lazy(() => PersonaViewMapRouteSchema))
      .max(8)
      .optional(),
    links: z
      .array(z.lazy(() => PersonaViewMapLinkSchema))
      .max(6)
      .optional(),
    static: z.boolean().optional(),
    show_list: z.boolean().optional(),
  })
  .passthrough() as z.ZodType<PersonaViewMapComponent>;
export const PersonaViewMapTravelModeSchema: z.ZodType<PersonaViewMapTravelMode> = z.union([
  z.literal("driving"),
  z.literal("walking"),
  z.literal("transit"),
  z.literal("cycling"),
]) as z.ZodType<PersonaViewMapTravelMode>;
export const PersonaViewMapMarkerKindSchema: z.ZodType<PersonaViewMapMarkerKind> = z.union([
  z.literal("origin"),
  z.literal("destination"),
  z.literal("waypoint"),
  z.literal("pin"),
  z.literal("user"),
]) as z.ZodType<PersonaViewMapMarkerKind>;
export const PersonaViewMapCoordinateSchema: z.ZodType<PersonaViewMapCoordinate> = z
  .object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) })
  .passthrough() as z.ZodType<PersonaViewMapCoordinate>;
export const PersonaViewMapViewportSchema: z.ZodType<PersonaViewMapViewport> = z
  .object({
    center: z.lazy(() => PersonaViewMapCoordinateSchema),
    span_lat: z.number().min(0.0001).max(180).optional(),
    span_lon: z.number().min(0.0001).max(360).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewMapViewport>;
export const PersonaViewMapMarkerSchema: z.ZodType<PersonaViewMapMarker> = z
  .object({
    id: z.string().min(1).max(128),
    lat: z.number().min(-90).max(90),
    lon: z.number().min(-180).max(180),
    kind: z.lazy(() => PersonaViewMapMarkerKindSchema).optional(),
    label: z.string().min(1).max(200),
    subtitle: z.string().max(200).optional(),
    detail: z.string().max(2000).optional(),
    icon: z.lazy(() => PersonaViewNavIconSchema).optional(),
    tone: z.lazy(() => PersonaViewToneSchema).optional(),
    color: z.lazy(() => PersonaViewColorSchema).optional(),
    action: z.lazy(() => PersonaViewActionSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewMapMarker>;
export const PersonaViewMapRouteSchema: z.ZodType<PersonaViewMapRoute> = z
  .object({
    id: z.string().min(1).max(128),
    label: z.string().max(200).optional(),
    mode: z.lazy(() => PersonaViewMapTravelModeSchema).optional(),
    distance_meters: z.number().int().min(0).max(100000000).optional(),
    duration_seconds: z.number().int().min(0).max(100000000).optional(),
    summary: z.string().max(200).optional(),
    selected: z.boolean().optional(),
    tone: z.lazy(() => PersonaViewToneSchema).optional(),
    color: z.lazy(() => PersonaViewColorSchema).optional(),
    points: z
      .array(z.lazy(() => PersonaViewMapCoordinateSchema))
      .min(2)
      .max(1000),
  })
  .passthrough() as z.ZodType<PersonaViewMapRoute>;
export const PersonaViewMapLinkSchema: z.ZodType<PersonaViewMapLink> = z
  .object({
    title: z.string().min(1).max(80),
    url: z.string().min(1).max(2000).regex(new RegExp("^https://[^/?#]+")),
  })
  .strict() as z.ZodType<PersonaViewMapLink>;
export const PersonaViewImageSourceSchema: z.ZodType<PersonaViewImageSource> = z
  .object({
    url: z.string().max(4096).regex(new RegExp("^https://[^/?#]+")).optional(),
    ref: z.string().min(1).max(256).optional(),
    path: z
      .string()
      .max(2048)
      .regex(new RegExp("^/api/v1/extensions/[^/]+/-/image/[A-Za-z0-9_.-]+$"))
      .optional(),
    width: z.number().int().min(1).max(8192).optional(),
    height: z.number().int().min(1).max(8192).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewImageSource>;
export const PersonaViewImageAspectSchema: z.ZodType<PersonaViewImageAspect> = z.union([
  z.literal("square"),
  z.literal("landscape"),
  z.literal("wide"),
  z.literal("portrait"),
  z.literal("auto"),
]) as z.ZodType<PersonaViewImageAspect>;
export const PersonaViewImageFitSchema: z.ZodType<PersonaViewImageFit> = z.union([
  z.literal("fill"),
  z.literal("fit"),
]) as z.ZodType<PersonaViewImageFit>;
export const PersonaViewRowControlKindSchema: z.ZodType<PersonaViewRowControlKind> = z.union([
  z.literal("switch"),
  z.literal("slider"),
  z.literal("stepper"),
]) as z.ZodType<PersonaViewRowControlKind>;
export const PersonaViewRowControlSchema: z.ZodType<PersonaViewRowControl> = z
  .object({
    kind: z.lazy(() => PersonaViewRowControlKindSchema),
    name: z.string().min(1).max(128),
    on: z.boolean().optional(),
    value: z.number().optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    step: z.number().optional(),
    unit: z.string().max(8).optional(),
    display: z.string().max(20).optional(),
    disabled: z.boolean().optional(),
    action: z.lazy(() => PersonaViewActionSchema),
  })
  .passthrough() as z.ZodType<PersonaViewRowControl>;
export const PersonaViewRowActionSchema: z.ZodType<PersonaViewRowAction> = z
  .object({
    title: z.string().min(1).max(20),
    icon: z.lazy(() => PersonaViewNavIconSchema).optional(),
    role: z.lazy(() => PersonaViewButtonRoleSchema).optional(),
    swipe: z.boolean().optional(),
    action: z.lazy(() => PersonaViewActionSchema),
  })
  .passthrough() as z.ZodType<PersonaViewRowAction>;
export const PersonaViewSparkSchema: z.ZodType<PersonaViewSpark> = z
  .object({
    values: z.array(z.number()).min(2).max(60),
    color: z.lazy(() => PersonaViewColorSchema).optional(),
    tone: z.lazy(() => PersonaViewToneSchema).optional(),
    fill: z.boolean().optional(),
  })
  .passthrough() as z.ZodType<PersonaViewSpark>;
export const PersonaViewTileWidthSchema: z.ZodType<PersonaViewTileWidth> = z.union([
  z.literal("narrow"),
  z.literal("regular"),
  z.literal("wide"),
]) as z.ZodType<PersonaViewTileWidth>;
export const PersonaViewTileSchema: z.ZodType<PersonaViewTile> = z
  .object({
    key: z.string().max(128).optional(),
    title: z.string().min(1).max(40),
    subtitle: z.string().max(80).optional(),
    value: z.string().max(40).optional(),
    icon: z.lazy(() => PersonaViewNavIconSchema).optional(),
    image: z.lazy(() => PersonaViewImageSourceSchema).optional(),
    color: z.lazy(() => PersonaViewColorSchema).optional(),
    badge: z.lazy(() => PersonaViewBadgeSchema).optional(),
    active: z.boolean().optional(),
    spark: z.lazy(() => PersonaViewSparkSchema).optional(),
    control: z.lazy(() => PersonaViewRowControlSchema).optional(),
    actions: z
      .array(z.lazy(() => PersonaViewRowActionSchema))
      .min(1)
      .max(4)
      .optional(),
    action: z.lazy(() => PersonaViewActionSchema).optional(),
    gauge: z.lazy(() => PersonaViewGaugeSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewTile>;
export const PersonaViewGaugeSchema: z.ZodType<PersonaViewGauge> = z
  .object({
    ratio: z.number().min(0).max(1),
    unit: z.string().max(8).optional(),
    color: z.lazy(() => PersonaViewColorSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewGauge>;
export const PersonaViewLayoutSchema: z.ZodType<PersonaViewLayout> = z.union([
  z.literal("stack"),
  z.literal("split"),
  z.literal("columns"),
]) as z.ZodType<PersonaViewLayout>;
export const PersonaViewPaneSchema: z.ZodType<PersonaViewPane> = z.union([
  z.literal("main"),
  z.literal("side"),
]) as z.ZodType<PersonaViewPane>;
export const PersonaViewSectionSpanSchema: z.ZodType<PersonaViewSectionSpan> = z.union([
  z.literal("full"),
]) as z.ZodType<PersonaViewSectionSpan>;
export const PersonaViewSectionLinkSchema: z.ZodType<PersonaViewSectionLink> = z
  .object({ title: z.string().min(1).max(40), action: z.lazy(() => PersonaViewActionSchema) })
  .passthrough() as z.ZodType<PersonaViewSectionLink>;
export const PersonaViewFileStatusSchema: z.ZodType<PersonaViewFileStatus> = z.union([
  z.literal("added"),
  z.literal("modified"),
  z.literal("deleted"),
  z.literal("renamed"),
]) as z.ZodType<PersonaViewFileStatus>;
export const PersonaViewDiffSideSchema: z.ZodType<PersonaViewDiffSide> = z.union([
  z.literal("old"),
  z.literal("new"),
]) as z.ZodType<PersonaViewDiffSide>;
export const PersonaViewTabsSchema: z.ZodType<PersonaViewTabs> = z
  .object({
    name: z.string().min(1),
    value: z.string().max(2000),
    items: z
      .array(z.lazy(() => PersonaViewTabSchema))
      .min(2)
      .max(8),
    action: z.lazy(() => PersonaViewActionSchema),
  })
  .passthrough() as z.ZodType<PersonaViewTabs>;
export const PersonaViewTabSchema: z.ZodType<PersonaViewTab> = z
  .object({
    value: z.string().min(1).max(2000),
    title: z.string().max(40).optional(),
    badge: z.string().max(8).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewTab>;
export const PersonaViewFactSchema: z.ZodType<PersonaViewFact> = z
  .object({
    label: z.string().max(200).optional(),
    value: z.string().min(1).max(2000),
    icon: z.lazy(() => PersonaViewNavIconSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewFact>;
export const PersonaViewCrumbSchema: z.ZodType<PersonaViewCrumb> = z
  .object({
    title: z.string().min(1).max(2000),
    action: z.lazy(() => PersonaViewActionSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewCrumb>;
export const PersonaViewTreeEntrySchema: z.ZodType<PersonaViewTreeEntry> = z
  .object({
    path: z.string().min(1).max(4096),
    kind: z.lazy(() => PersonaViewTreeEntryKindSchema).optional(),
    status: z.lazy(() => PersonaViewFileStatusSchema).optional(),
    additions: z.number().int().min(0).optional(),
    deletions: z.number().int().min(0).optional(),
    comments: z.number().int().min(0).optional(),
    badge: z.lazy(() => PersonaViewBadgeSchema).optional(),
    viewed: z.boolean().optional(),
    generated: z.boolean().optional(),
  })
  .passthrough() as z.ZodType<PersonaViewTreeEntry>;
export const PersonaViewTreeEntryKindSchema: z.ZodType<PersonaViewTreeEntryKind> = z.union([
  z.literal("file"),
  z.literal("dir"),
]) as z.ZodType<PersonaViewTreeEntryKind>;
export const PersonaViewLineRangeSchema: z.ZodType<PersonaViewLineRange> = z
  .object({ start: z.number().int().min(1), end: z.number().int().min(1) })
  .passthrough() as z.ZodType<PersonaViewLineRange>;
export const PersonaViewHunkSchema: z.ZodType<PersonaViewHunk> = z
  .object({
    header: z.string().max(2000).optional(),
    old_start: z.number().int().min(0),
    new_start: z.number().int().min(0),
    lines: z.array(z.string().max(20000)).max(20000),
  })
  .passthrough() as z.ZodType<PersonaViewHunk>;
export const PersonaViewThreadSchema: z.ZodType<PersonaViewThread> = z
  .object({
    id: z.string().max(256).optional(),
    side: z.lazy(() => PersonaViewDiffSideSchema),
    line: z.number().int().min(1),
    start_line: z.number().int().min(1).optional(),
    resolved: z.boolean().optional(),
    outdated: z.boolean().optional(),
    comments: z
      .array(z.lazy(() => PersonaViewCommentSchema))
      .min(1)
      .max(200),
    reply: z.lazy(() => PersonaViewActionSchema).optional(),
    pending: z.boolean().optional(),
    resolve: z.lazy(() => PersonaViewActionSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewThread>;
export const PersonaViewCommentSchema: z.ZodType<PersonaViewComment> = z
  .object({
    id: z.string().max(256).optional(),
    author: z.string().min(1).max(200),
    avatar: z.lazy(() => PersonaViewAvatarSchema).optional(),
    at: z.string().optional(),
    body: z.string().max(20000).optional(),
    badge: z.lazy(() => PersonaViewBadgeSchema).optional(),
    event: z.boolean().optional(),
  })
  .passthrough() as z.ZodType<PersonaViewComment>;
export const PersonaViewComposerButtonSchema: z.ZodType<PersonaViewComposerButton> = z
  .object({
    title: z.string().min(1).max(2000),
    action: z.lazy(() => PersonaViewActionSchema),
    tone: z.lazy(() => PersonaViewToneSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewComposerButton>;
export const PersonaViewAssistantViewSchema: z.ZodType<PersonaViewAssistantView> = z
  .object({
    id: z.string().min(1).max(128),
    conversation: z.string().min(1).max(256),
    version: z.number().int().min(1).max(9007199254740991),
    view: z.lazy(() => PersonaViewViewSchema),
    created_at: z.string(),
    updated_at: z.string(),
    sensitivity: z.lazy(() => PersonaViewViewSensitivitySchema).optional(),
    pin: z.lazy(() => PersonaViewAssistantViewPinSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewAssistantView>;
export const PersonaViewAssistantViewPinSchema: z.ZodType<PersonaViewAssistantViewPin> = z.union([
  z.literal("top"),
]) as z.ZodType<PersonaViewAssistantViewPin>;
export const PersonaViewViewActionSchema: z.ZodType<PersonaViewViewAction> = z
  .object({
    key: z.string().min(1).max(512),
    action: z.string().min(1).max(128),
    page: z.string().max(64).optional(),
    values: z.object({}).catchall(z.string().max(2000)).optional(),
    client_msg_id: z.string().min(1).max(128),
    status: z.lazy(() => PersonaViewViewActionStatusSchema),
    revision: z.number().int().min(1).max(9007199254740991).optional(),
    error: z.string().max(2000).optional(),
    updated_at: z.string().optional(),
    at: z.string(),
    kind: z.lazy(() => PersonaViewViewActionKindSchema).optional(),
    version: z.number().int().min(1).max(9007199254740991).optional(),
    text: z.string().max(2000).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewViewAction>;
export const PersonaViewViewActionStatusSchema: z.ZodType<PersonaViewViewActionStatus> = z.union([
  z.literal("pending"),
  z.literal("sent"),
  z.literal("failed"),
]) as z.ZodType<PersonaViewViewActionStatus>;
export const PersonaViewViewActionKindSchema: z.ZodType<PersonaViewViewActionKind> = z.union([
  z.literal("action"),
  z.literal("html"),
]) as z.ZodType<PersonaViewViewActionKind>;
export const PersonaViewViewActionInputSchema: z.ZodType<PersonaViewViewActionInput> = z
  .object({
    action: z.string().min(1).max(128),
    page: z.string().max(64).optional(),
    values: z.object({}).catchall(z.string().max(2000)).optional(),
    client_msg_id: z.string().min(1).max(128),
    confirmed: z.boolean().optional(),
    expected_version: z.number().int().min(1).max(9007199254740991).optional(),
  })
  .strict() as z.ZodType<PersonaViewViewActionInput>;
export const PersonaViewAssistantHTMLActionKindSchema: z.ZodType<PersonaViewAssistantHTMLActionKind> =
  z.union([z.literal("reply"), z.literal("open")]) as z.ZodType<PersonaViewAssistantHTMLActionKind>;
export const PersonaViewAssistantHTMLActionInputSchema: z.ZodType<PersonaViewAssistantHTMLActionInput> =
  z
    .object({
      kind: z.lazy(() => PersonaViewAssistantHTMLActionKindSchema),
      component_key: z.string().min(1).max(128),
      page: z.string().max(64).optional(),
      expected_version: z.number().int().min(1).max(9007199254740991),
      text: z.string().min(1).max(2000).optional(),
      url: z.string().min(1).max(2048).optional(),
      client_msg_id: z.string().min(1).max(128),
      confirmed: z.literal(true),
    })
    .strict() as z.ZodType<PersonaViewAssistantHTMLActionInput>;
export const PersonaViewAssistantHTMLOpenResultSchema: z.ZodType<PersonaViewAssistantHTMLOpenResult> =
  z
    .object({ open: z.string().min(1), version: z.number().int().min(1).max(9007199254740991) })
    .passthrough() as z.ZodType<PersonaViewAssistantHTMLOpenResult>;
export const PersonaViewViewChangedErrorSchema: z.ZodType<PersonaViewViewChangedError> = z
  .object({
    error: z.string(),
    code: z.literal("view_changed"),
    version: z.number().int().min(1).max(9007199254740991),
    view: z.lazy(() => PersonaViewAssistantViewSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewViewChangedError>;
export const PersonaViewActionSchema: z.ZodType<PersonaViewAction> = z
  .object({
    id: z.string().min(1).max(128),
    confirm: z.string().optional(),
    submit: z.boolean().optional(),
    reply: z.string().min(1).max(2000).optional(),
    open: z.string().min(1).max(4096).optional(),
    pop: z.boolean().optional(),
    push: z.lazy(() => PersonaViewPushSchema).optional(),
    set: z.lazy(() => PersonaViewSetActionTargetSchema).optional(),
    values: z
      .object({})
      .catchall(z.lazy(() => PersonaViewBindableStringSchema))
      .refine((v) => Object.keys(v).length <= 8)
      .optional(),
  })
  .passthrough() as z.ZodType<PersonaViewAction>;
export const PersonaViewPushSchema: z.ZodType<PersonaViewPush> = z
  .object({
    ui: z.string().max(64).optional(),
    page: z.string().min(1).max(64).optional(),
    state: z.string().optional(),
    title: z.string().max(2000).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewPush>;
export const PersonaViewSearchSchema: z.ZodType<PersonaViewSearch> = z
  .object({
    placeholder: z.string().max(2000).optional(),
    value: z.string().max(2000).optional(),
    action: z.lazy(() => PersonaViewActionSchema),
  })
  .passthrough() as z.ZodType<PersonaViewSearch>;
export const PersonaViewFilterSchema: z.ZodType<PersonaViewFilter> = z
  .object({
    name: z.string().min(1),
    title: z.string().max(2000).optional(),
    choices: z
      .array(z.lazy(() => PersonaViewChoiceSchema))
      .min(2)
      .max(100),
    value: z.string().max(2000),
    action: z.lazy(() => PersonaViewActionSchema),
  })
  .passthrough() as z.ZodType<PersonaViewFilter>;
export const PersonaViewMoreSchema: z.ZodType<PersonaViewMore> = z
  .object({ title: z.string().max(2000).optional(), action: z.lazy(() => PersonaViewActionSchema) })
  .passthrough() as z.ZodType<PersonaViewMore>;
export const PersonaViewAvatarSchema: z.ZodType<PersonaViewAvatar> = z
  .object({
    url: z.string().regex(new RegExp("^https://[^/?#]+")).optional(),
    text: z.string().max(2).optional(),
    ref: z.string().min(1).max(256).optional(),
    path: z
      .string()
      .max(2048)
      .regex(new RegExp("^/api/v1/extensions/[^/]+/-/image/[A-Za-z0-9_.-]+$"))
      .optional(),
  })
  .passthrough() as z.ZodType<PersonaViewAvatar>;
export const PersonaViewThumbnailSchema: z.ZodType<PersonaViewThumbnail> = z
  .object({
    url: z.string().regex(new RegExp("^https://[^/?#]+")).optional(),
    aspect: z.lazy(() => PersonaViewThumbnailAspectSchema).optional(),
    ref: z.string().min(1).max(256).optional(),
    path: z
      .string()
      .max(2048)
      .regex(new RegExp("^/api/v1/extensions/[^/]+/-/image/[A-Za-z0-9_.-]+$"))
      .optional(),
  })
  .passthrough() as z.ZodType<PersonaViewThumbnail>;
export const PersonaViewThumbnailAspectSchema: z.ZodType<PersonaViewThumbnailAspect> = z.union([
  z.literal("square"),
  z.literal("wide"),
]) as z.ZodType<PersonaViewThumbnailAspect>;
export const PersonaViewTableAlignSchema: z.ZodType<PersonaViewTableAlign> = z.union([
  z.literal("start"),
  z.literal("end"),
]) as z.ZodType<PersonaViewTableAlign>;
export const PersonaViewTableColumnSchema: z.ZodType<PersonaViewTableColumn> = z
  .object({
    title: z.string().max(200),
    align: z.lazy(() => PersonaViewTableAlignSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewTableColumn>;
export const PersonaViewEmptyButtonSchema: z.ZodType<PersonaViewEmptyButton> = z
  .object({ title: z.string().min(1).max(2000), action: z.lazy(() => PersonaViewActionSchema) })
  .passthrough() as z.ZodType<PersonaViewEmptyButton>;
export const PersonaViewViewCountSchema: z.ZodType<PersonaViewViewCount> = z
  .object({
    label: z.string().min(1).max(40),
    count: z.number().int().min(0).max(9999),
    color: z.lazy(() => PersonaViewColorSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewViewCount>;
export const PersonaViewBadgeSchema: z.ZodType<PersonaViewBadge> = z
  .object({
    text: z.lazy(() => PersonaViewBindableStringSchema),
    tone: z.lazy(() => PersonaViewBindableToneSchema).optional(),
    color: z.lazy(() => PersonaViewBindableColorSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewBadge>;
export const PersonaViewChoiceSchema: z.ZodType<PersonaViewChoice> = z
  .object({ value: z.string(), title: z.string().optional() })
  .passthrough() as z.ZodType<PersonaViewChoice>;
export const PersonaViewChartSeriesSchema: z.ZodType<PersonaViewChartSeries> = z
  .object({
    name: z.string().max(40).optional(),
    tone: z.lazy(() => PersonaViewToneSchema).optional(),
    points: z
      .array(z.lazy(() => PersonaViewChartPointSchema))
      .min(1)
      .max(240),
    color: z.lazy(() => PersonaViewColorSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewChartSeries>;
export const PersonaViewChartPointSchema: z.ZodType<PersonaViewChartPoint> = z
  .object({
    label: z.string().max(40),
    value: z.number(),
    display: z.string().max(40).optional(),
    open: z.number().optional(),
    high: z.number().optional(),
    low: z.number().optional(),
    close: z.number().optional(),
    volume: z.number().min(0).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewChartPoint>;
export const PersonaViewStatSchema: z.ZodType<PersonaViewStat> = z
  .object({
    label: z.lazy(() => PersonaViewBindableStringSchema),
    value: z.lazy(() => PersonaViewBindableStringSchema),
    detail: z.lazy(() => PersonaViewBindableStringSchema).optional(),
    tone: z.lazy(() => PersonaViewBindableToneSchema).optional(),
    spark: z.lazy(() => PersonaViewSparkSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewStat>;
export const PersonaViewActionResultSchema: z.ZodType<PersonaViewActionResult> = z
  .object({
    view: z.lazy(() => PersonaViewViewSchema).optional(),
    toast: z.string().optional(),
    open_url: z.string().optional(),
    push: z.lazy(() => PersonaViewPushSchema).optional(),
    pop: z.boolean().optional(),
    lines: z.lazy(() => PersonaViewFileLinesSchema).optional(),
    items: z
      .array(z.lazy(() => PersonaViewComponentSchema))
      .max(50)
      .optional(),
  })
  .passthrough() as z.ZodType<PersonaViewActionResult>;
export const PersonaViewFileLinesSchema: z.ZodType<PersonaViewFileLines> = z
  .object({
    path: z.string().min(1).max(4096),
    side: z.lazy(() => PersonaViewDiffSideSchema).optional(),
    start: z.number().int().min(1),
    lines: z.array(z.string().max(20000)).max(20000),
    total: z.number().int().min(0).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewFileLines>;
export const PersonaViewReviewSchema: z.ZodType<PersonaViewReview> = z
  .object({
    count: z.number().int().min(0),
    name: z.string().min(1),
    placeholder: z.string().max(2000).optional(),
    buttons: z
      .array(z.lazy(() => PersonaViewComposerButtonSchema))
      .min(1)
      .max(4),
    discard: z.lazy(() => PersonaViewActionSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewReview>;
export const PersonaViewPersonaCardKindSchema: z.ZodType<PersonaViewPersonaCardKind> = z.union([
  z.literal("stat"),
  z.literal("stacked_bar"),
  z.literal("line"),
  z.literal("bar"),
  z.literal("ring"),
]) as z.ZodType<PersonaViewPersonaCardKind>;
export const PersonaViewPersonaCardSchema: z.ZodType<PersonaViewPersonaCard> = z
  .object({
    type: z.lazy(() => PersonaViewPersonaCardKindSchema),
    title: z.string().optional(),
    subtitle: z.string().optional(),
    value: z.number().optional(),
    unit: z.string().optional(),
    note: z.string().optional(),
    total: z.lazy(() => PersonaViewCardAmountSchema).optional(),
    segments: z.array(z.lazy(() => PersonaViewCardPartSchema)).optional(),
    rest: z.lazy(() => PersonaViewCardPartSchema).optional(),
    points: z.array(z.lazy(() => PersonaViewCardPartSchema)).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewPersonaCard>;
export const PersonaViewCardAmountSchema: z.ZodType<PersonaViewCardAmount> = z
  .object({ value: z.number(), unit: z.string().optional() })
  .passthrough() as z.ZodType<PersonaViewCardAmount>;
export const PersonaViewCardPartSchema: z.ZodType<PersonaViewCardPart> = z
  .object({ label: z.string(), value: z.number(), note: z.string().optional() })
  .passthrough() as z.ZodType<PersonaViewCardPart>;
export const PersonaViewViewDisplayModeSchema: z.ZodType<PersonaViewViewDisplayMode> = z.union([
  z.literal("inline"),
  z.literal("side_panel"),
  z.literal("fullscreen"),
]) as z.ZodType<PersonaViewViewDisplayMode>;
export const PersonaViewViewSensitivitySchema: z.ZodType<PersonaViewViewSensitivity> = z.union([
  z.literal("sensitive"),
  z.literal("non_sensitive"),
]) as z.ZodType<PersonaViewViewSensitivity>;
export const PersonaViewDataModelSchema: z.ZodType<PersonaViewDataModel> = z
  .object({})
  .passthrough()
  .refine((v) => Object.keys(v).length <= 128) as z.ZodType<PersonaViewDataModel>;
export const PersonaViewExprOpSchema: z.ZodType<PersonaViewExprOp> = z.union([
  z.literal("add"),
  z.literal("sub"),
  z.literal("mul"),
  z.literal("div"),
  z.literal("mod"),
  z.literal("round"),
  z.literal("clamp"),
  z.literal("min"),
  z.literal("max"),
  z.literal("eq"),
  z.literal("ne"),
  z.literal("lt"),
  z.literal("lte"),
  z.literal("gt"),
  z.literal("gte"),
  z.literal("and"),
  z.literal("or"),
  z.literal("not"),
  z.literal("if"),
  z.literal("fmt"),
  z.literal("concat"),
  z.literal("fixed"),
  z.literal("percent"),
  z.literal("get"),
  z.literal("len"),
  z.literal("map"),
  z.literal("index"),
  z.literal("lookup"),
]) as z.ZodType<PersonaViewExprOp>;
export const PersonaViewExprArgSchema: z.ZodType<PersonaViewExprArg> =
  z.unknown() as z.ZodType<PersonaViewExprArg>;
export const PersonaViewExprCallSchema: z.ZodType<PersonaViewExprCall> = z
  .object({
    $expr: z
      .array(z.lazy(() => PersonaViewExprArgSchema))
      .min(1)
      .max(16),
  })
  .strict() as z.ZodType<PersonaViewExprCall>;
export const PersonaViewExprNodeSchema: z.ZodType<PersonaViewExprNode> = z
  .union([
    z.lazy(() => PersonaViewExprCallSchema),
    z.string().max(2000),
    z.number(),
    z.boolean(),
    z.null(),
  ])
  .refine(
    (v) =>
      [
        z.lazy(() => PersonaViewExprCallSchema),
        z.string().max(2000),
        z.number(),
        z.boolean(),
        z.null(),
      ].filter((s) => s.safeParse(v).success).length === 1,
  ) as z.ZodType<PersonaViewExprNode>;
export const PersonaViewBindableStringSchema: z.ZodType<PersonaViewBindableString> = z
  .union([z.string(), z.lazy(() => PersonaViewExprCallSchema)])
  .refine(
    (v) =>
      [z.string(), z.lazy(() => PersonaViewExprCallSchema)].filter((s) => s.safeParse(v).success)
        .length === 1,
  ) as z.ZodType<PersonaViewBindableString>;
export const PersonaViewBindableNumberSchema: z.ZodType<PersonaViewBindableNumber> = z
  .union([z.number(), z.lazy(() => PersonaViewExprCallSchema)])
  .refine(
    (v) =>
      [z.number(), z.lazy(() => PersonaViewExprCallSchema)].filter((s) => s.safeParse(v).success)
        .length === 1,
  ) as z.ZodType<PersonaViewBindableNumber>;
export const PersonaViewBindableBooleanSchema: z.ZodType<PersonaViewBindableBoolean> = z
  .union([z.boolean(), z.lazy(() => PersonaViewExprCallSchema)])
  .refine(
    (v) =>
      [z.boolean(), z.lazy(() => PersonaViewExprCallSchema)].filter((s) => s.safeParse(v).success)
        .length === 1,
  ) as z.ZodType<PersonaViewBindableBoolean>;
export const PersonaViewBindableToneSchema: z.ZodType<PersonaViewBindableTone> = z
  .union([z.lazy(() => PersonaViewToneSchema), z.lazy(() => PersonaViewExprCallSchema)])
  .refine(
    (v) =>
      [z.lazy(() => PersonaViewToneSchema), z.lazy(() => PersonaViewExprCallSchema)].filter(
        (s) => s.safeParse(v).success,
      ).length === 1,
  ) as z.ZodType<PersonaViewBindableTone>;
export const PersonaViewBindableColorSchema: z.ZodType<PersonaViewBindableColor> = z
  .union([z.lazy(() => PersonaViewColorSchema), z.lazy(() => PersonaViewExprCallSchema)])
  .refine(
    (v) =>
      [z.lazy(() => PersonaViewColorSchema), z.lazy(() => PersonaViewExprCallSchema)].filter(
        (s) => s.safeParse(v).success,
      ).length === 1,
  ) as z.ZodType<PersonaViewBindableColor>;
export const PersonaViewSetActionTargetSchema: z.ZodType<PersonaViewSetActionTarget> = z
  .object({})
  .catchall(z.lazy(() => PersonaViewExprNodeSchema))
  .refine((v) => Object.keys(v).length >= 1)
  .refine((v) => Object.keys(v).length <= 16) as z.ZodType<PersonaViewSetActionTarget>;
export const PersonaViewCellIDSchema: z.ZodType<PersonaViewCellID> = z
  .string()
  .min(1)
  .max(64) as z.ZodType<PersonaViewCellID>;
export const PersonaViewCellItemSchema: z.ZodType<PersonaViewCellItem> = z
  .object({
    id: z.lazy(() => PersonaViewCellIDSchema).optional(),
    label: z.lazy(() => PersonaViewBindableStringSchema),
    value: z.lazy(() => PersonaViewBindableStringSchema).optional(),
    tone: z.lazy(() => PersonaViewBindableToneSchema).optional(),
    color: z.lazy(() => PersonaViewBindableColorSchema).optional(),
    active: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    width_ratio: z.lazy(() => PersonaViewBindableNumberSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewCellItem>;
export const PersonaViewCellStripComponentSchema: z.ZodType<PersonaViewCellStripComponent> = z
  .object({
    type: z.literal("cell_strip"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    title: z.lazy(() => PersonaViewBindableStringSchema).optional(),
    caption: z.lazy(() => PersonaViewBindableStringSchema).optional(),
    cells: z
      .array(z.lazy(() => PersonaViewCellItemSchema))
      .min(1)
      .max(64),
  })
  .passthrough() as z.ZodType<PersonaViewCellStripComponent>;
export const PersonaViewMatrixGridComponentSchema: z.ZodType<PersonaViewMatrixGridComponent> = z
  .object({
    type: z.literal("matrix_grid"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    title: z.lazy(() => PersonaViewBindableStringSchema).optional(),
    columns: z.number().int().min(1).max(16),
    row_labels: z
      .array(z.lazy(() => PersonaViewBindableStringSchema))
      .max(16)
      .optional(),
    col_labels: z
      .array(z.lazy(() => PersonaViewBindableStringSchema))
      .max(16)
      .optional(),
    cells: z
      .array(z.lazy(() => PersonaViewCellItemSchema))
      .min(1)
      .max(256),
  })
  .passthrough() as z.ZodType<PersonaViewMatrixGridComponent>;
export const PersonaViewDiagramNodeKindSchema: z.ZodType<PersonaViewDiagramNodeKind> = z.union([
  z.literal("rect"),
  z.literal("circle"),
  z.literal("line"),
  z.literal("path"),
  z.literal("text"),
  z.literal("group"),
]) as z.ZodType<PersonaViewDiagramNodeKind>;
export const PersonaViewDiagramTextAnchorSchema: z.ZodType<PersonaViewDiagramTextAnchor> = z.union([
  z.literal("start"),
  z.literal("middle"),
  z.literal("end"),
]) as z.ZodType<PersonaViewDiagramTextAnchor>;
export const PersonaViewDiagramNodeSchema: z.ZodType<PersonaViewDiagramNode> = z
  .object({
    kind: z.lazy(() => PersonaViewDiagramNodeKindSchema),
    x: z.lazy(() => PersonaViewBindableNumberSchema).optional(),
    y: z.lazy(() => PersonaViewBindableNumberSchema).optional(),
    x2: z.lazy(() => PersonaViewBindableNumberSchema).optional(),
    y2: z.lazy(() => PersonaViewBindableNumberSchema).optional(),
    w: z.lazy(() => PersonaViewBindableNumberSchema).optional(),
    h: z.lazy(() => PersonaViewBindableNumberSchema).optional(),
    r: z.lazy(() => PersonaViewBindableNumberSchema).optional(),
    rx: z.lazy(() => PersonaViewBindableNumberSchema).optional(),
    d: z.string().max(4096).optional(),
    text: z.lazy(() => PersonaViewBindableStringSchema).optional(),
    text_anchor: z.lazy(() => PersonaViewDiagramTextAnchorSchema).optional(),
    fill_tone: z.lazy(() => PersonaViewBindableToneSchema).optional(),
    fill_color: z.lazy(() => PersonaViewBindableColorSchema).optional(),
    stroke_tone: z.lazy(() => PersonaViewBindableToneSchema).optional(),
    stroke_color: z.lazy(() => PersonaViewBindableColorSchema).optional(),
    stroke_width: z.lazy(() => PersonaViewBindableNumberSchema).optional(),
    opacity: z.lazy(() => PersonaViewBindableNumberSchema).optional(),
    children: z
      .array(z.lazy(() => PersonaViewDiagramNodeSchema))
      .max(64)
      .optional(),
  })
  .passthrough() as z.ZodType<PersonaViewDiagramNode>;
export const PersonaViewDiagramComponentSchema: z.ZodType<PersonaViewDiagramComponent> = z
  .object({
    type: z.literal("diagram"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    alt: z.string().min(1).max(300),
    view_box: z.array(z.number()).min(4).max(4),
    aspect: z.lazy(() => PersonaViewImageAspectSchema).optional(),
    nodes: z
      .array(z.lazy(() => PersonaViewDiagramNodeSchema))
      .min(1)
      .max(128),
  })
  .passthrough() as z.ZodType<PersonaViewDiagramComponent>;
export const PersonaViewFormulaTermKindSchema: z.ZodType<PersonaViewFormulaTermKind> = z.union([
  z.literal("symbol"),
  z.literal("op"),
  z.literal("value"),
  z.literal("fraction"),
  z.literal("group"),
]) as z.ZodType<PersonaViewFormulaTermKind>;
export const PersonaViewFormulaTermSchema: z.ZodType<PersonaViewFormulaTerm> = z
  .object({
    kind: z.lazy(() => PersonaViewFormulaTermKindSchema),
    text: z.lazy(() => PersonaViewBindableStringSchema).optional(),
    sub: z.lazy(() => PersonaViewBindableStringSchema).optional(),
    sup: z.lazy(() => PersonaViewBindableStringSchema).optional(),
    tone: z.lazy(() => PersonaViewBindableToneSchema).optional(),
    color: z.lazy(() => PersonaViewBindableColorSchema).optional(),
    num: z
      .array(z.lazy(() => PersonaViewFormulaTermSchema))
      .max(16)
      .optional(),
    den: z
      .array(z.lazy(() => PersonaViewFormulaTermSchema))
      .max(16)
      .optional(),
    children: z
      .array(z.lazy(() => PersonaViewFormulaTermSchema))
      .max(16)
      .optional(),
  })
  .passthrough() as z.ZodType<PersonaViewFormulaTerm>;
export const PersonaViewFormulaComponentSchema: z.ZodType<PersonaViewFormulaComponent> = z
  .object({
    type: z.literal("formula"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    title: z.lazy(() => PersonaViewBindableStringSchema).optional(),
    terms: z
      .array(z.lazy(() => PersonaViewFormulaTermSchema))
      .min(1)
      .max(32),
    caption: z.lazy(() => PersonaViewBindableStringSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewFormulaComponent>;
export const PersonaViewControlBarKindSchema: z.ZodType<PersonaViewControlBarKind> = z.union([
  z.literal("pills"),
  z.literal("slider"),
]) as z.ZodType<PersonaViewControlBarKind>;
export const PersonaViewControlBarValueSchema: z.ZodType<PersonaViewControlBarValue> = z
  .union([z.string().max(2000), z.number(), z.boolean()])
  .refine(
    (v) =>
      [z.string().max(2000), z.number(), z.boolean()].filter((s) => s.safeParse(v).success)
        .length === 1,
  ) as z.ZodType<PersonaViewControlBarValue>;
export const PersonaViewControlBarOptionSchema: z.ZodType<PersonaViewControlBarOption> = z
  .object({
    label: z.string().min(1).max(40),
    value: z.lazy(() => PersonaViewControlBarValueSchema),
  })
  .passthrough() as z.ZodType<PersonaViewControlBarOption>;
export const PersonaViewControlBarComponentSchema: z.ZodType<PersonaViewControlBarComponent> = z
  .object({
    type: z.literal("control_bar"),
    visible: z.lazy(() => PersonaViewBindableBooleanSchema).optional(),
    key: z.string().max(128).optional(),
    kind: z.lazy(() => PersonaViewControlBarKindSchema),
    label: z.string().max(80).optional(),
    bind: z.string().min(1).max(64),
    options: z
      .array(z.lazy(() => PersonaViewControlBarOptionSchema))
      .min(2)
      .max(8)
      .optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    step: z.number().optional(),
    unit: z.string().max(16).optional(),
  })
  .passthrough() as z.ZodType<PersonaViewControlBarComponent>;
export const PersonaManifestIDSchema: z.ZodType<PersonaManifestID> = z
  .string()
  .regex(new RegExp("^[a-z0-9][a-z0-9_-]{0,31}$")) as z.ZodType<PersonaManifestID>;
export const PersonaManifestHostSchema: z.ZodType<PersonaManifestHost> = z
  .string()
  .max(253)
  .regex(
    new RegExp(
      "^(\\*\\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$",
    ),
  ) as z.ZodType<PersonaManifestHost>;
export const PersonaManifestExactHostSchema: z.ZodType<PersonaManifestExactHost> = z
  .string()
  .max(253)
  .regex(
    new RegExp("^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$"),
  ) as z.ZodType<PersonaManifestExactHost>;
export const PersonaManifestNetworkEntrySchema: z.ZodType<PersonaManifestNetworkEntry> = z
  .string()
  .max(253)
  .regex(
    new RegExp(
      "^((\\*\\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?|config:[a-z_][a-z0-9_]{0,63}(\\[\\]\\.[a-z_][a-z0-9_]{0,63})?(:http)?)$",
    ),
  ) as z.ZodType<PersonaManifestNetworkEntry>;
export const PersonaManifestActivationEventSchema: z.ZodType<PersonaManifestActivationEvent> =
  z.union([
    z.literal("on_startup"),
    z.literal("on_call"),
    z.literal("on_http"),
  ]) as z.ZodType<PersonaManifestActivationEvent>;
export const PersonaManifestVersionRangeSchema: z.ZodType<PersonaManifestVersionRange> = z
  .string()
  .regex(
    new RegExp(
      "^(\\s*(>=|<)(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?(\\s+(>=|<)(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?)*\\s*)?$",
    ),
  ) as z.ZodType<PersonaManifestVersionRange>;
export const PersonaManifestManifestSchema: z.ZodType<PersonaManifestManifest> = z
  .object({
    manifest_version: z.literal(1),
    id: z.lazy(() => PersonaManifestIDSchema),
    name: z.string().min(1).max(40).regex(new RegExp("\\S")),
    version: z
      .string()
      .regex(new RegExp("^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$")),
    description: z.string().optional(),
    publisher: z.string().optional(),
    homepage: z
      .string()
      .regex(
        new RegExp(
          "^https://([A-Za-z0-9._~!$&'()*+,;=:%@-]*@)?[^\\x00-\\x20\\x7f/?#@\\\\^`{|}]+([/?#][^\\x00-\\x1f\\x7f]*)?$",
        ),
      )
      .optional(),
    icon: z.literal("assets/icon.png").optional(),
    categories: z.array(z.string().regex(new RegExp("^[a-z][a-z0-9_-]{1,31}$"))).optional(),
    tags: z.array(z.string().min(1).max(24)).max(16).optional(),
    clients: z
      .array(z.lazy(() => PersonaViewPlatformSchema))
      .min(1)
      .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length)
      .optional(),
    engines: z.lazy(() => PersonaManifestEnginesSchema).optional(),
    runtime: z.lazy(() => PersonaManifestRuntimeSchema).optional(),
    node: z.lazy(() => PersonaManifestNodeRuntimeSchema).optional(),
    activation_events: z.array(z.lazy(() => PersonaManifestActivationEventSchema)).optional(),
    contributes: z.lazy(() => PersonaManifestContributesSchema).optional(),
    off_by_default: z
      .array(z.string().regex(new RegExp("^[a-z0-9_.-]+/[a-z0-9][a-z0-9_-]*$")))
      .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length)
      .optional(),
    depends: z
      .array(z.lazy(() => PersonaManifestDependencySchema))
      .max(32)
      .optional(),
    exports: z.lazy(() => PersonaManifestExportsSchema).optional(),
    extension_pack: z
      .array(z.lazy(() => PersonaManifestPackMemberSchema))
      .min(1)
      .max(64)
      .optional(),
    configuration: z.unknown().optional(),
    secrets: z
      .array(z.lazy(() => PersonaManifestSecretSpecSchema))
      .max(32)
      .optional(),
    setup_guide: z.lazy(() => PersonaManifestSetupGuideSpecSchema).optional(),
    settings_check: z.boolean().optional(),
    permissions: z.lazy(() => PersonaManifestPermissionsSchema).optional(),
    tools: z
      .array(z.lazy(() => PersonaManifestToolSpecSchema))
      .max(8)
      .optional(),
    auth: z.lazy(() => PersonaManifestAuthSpecSchema).optional(),
    host_integrations: z
      .array(z.lazy(() => PersonaManifestHostIntegrationSpecSchema))
      .max(1)
      .optional(),
    upgrade: z.lazy(() => PersonaManifestUpgradeSpecSchema).optional(),
  })
  .strict()
  .and(
    z.union([
      z.unknown().refine(
        (v) =>
          !z
            .union([
              z
                .object({ runtime: z.unknown() })
                .passthrough()
                .refine((v) => ["runtime"].every((k) => Object.hasOwn(v, k))),
              z
                .object({ node: z.unknown() })
                .passthrough()
                .refine((v) => ["node"].every((k) => Object.hasOwn(v, k))),
            ])
            .safeParse(v).success,
      ),
      z
        .object({
          engines: z.union([
            z
              .object({ extension_protocol: z.unknown() })
              .passthrough()
              .refine((v) => ["extension_protocol"].every((k) => Object.hasOwn(v, k))),
            z
              .object({ plugin_protocol: z.unknown() })
              .passthrough()
              .refine((v) => ["plugin_protocol"].every((k) => Object.hasOwn(v, k))),
          ]),
        })
        .passthrough(),
    ]),
  ) as z.ZodType<PersonaManifestManifest>;
export const PersonaManifestHostIntegrationSpecSchema: z.ZodType<PersonaManifestHostIntegrationSpec> =
  z
    .object({
      id: z.union([z.literal("lark-cli")]),
      version: z.lazy(() => PersonaManifestVersionRangeSchema),
    })
    .strict() as z.ZodType<PersonaManifestHostIntegrationSpec>;
export const PersonaManifestToolSpecSchema: z.ZodType<PersonaManifestToolSpec> = z
  .object({
    name: z.string().regex(new RegExp("^[a-z0-9][a-z0-9._-]{0,31}$")),
    title: z.string().optional(),
    version: z.string().min(1).max(64),
    requires: z.array(z.string()).optional(),
    check: z.lazy(() => PersonaManifestToolCheckSchema).optional(),
    archive: z
      .object({})
      .catchall(z.lazy(() => PersonaManifestToolArchiveSchema))
      .optional(),
    npm: z.lazy(() => PersonaManifestToolNPMSchema).optional(),
  })
  .strict() as z.ZodType<PersonaManifestToolSpec>;
export const PersonaManifestToolCheckSchema: z.ZodType<PersonaManifestToolCheck> = z
  .object({
    args: z.array(z.string()).max(8).optional(),
    min_version: z.string().regex(new RegExp("[0-9]+\\.[0-9]+\\.[0-9]+")).optional(),
  })
  .strict() as z.ZodType<PersonaManifestToolCheck>;
export const PersonaManifestToolArchiveSchema: z.ZodType<PersonaManifestToolArchive> = z
  .object({
    url: z.string().regex(new RegExp("^https://")),
    sha256: z.string().regex(new RegExp("^[0-9a-f]{64}$")),
    path: z.string().optional(),
    mirrors: z
      .array(z.string().regex(new RegExp("^https://")))
      .max(4)
      .optional(),
  })
  .strict() as z.ZodType<PersonaManifestToolArchive>;
export const PersonaManifestToolNPMSchema: z.ZodType<PersonaManifestToolNPM> = z
  .object({
    package: z.string(),
    version: z.string(),
    integrity: z.string().regex(new RegExp("^sha(256|512)-")),
    registry: z.string().regex(new RegExp("^https://")).optional(),
    bin: z.string().optional(),
  })
  .strict() as z.ZodType<PersonaManifestToolNPM>;
export const PersonaManifestAuthModeSchema: z.ZodType<PersonaManifestAuthMode> = z.union([
  z.literal("steps"),
  z.literal("loopback_oauth"),
]) as z.ZodType<PersonaManifestAuthMode>;
export const PersonaManifestAuthSpecSchema: z.ZodType<PersonaManifestAuthSpec> = z
  .object({
    title: z.string().min(1).max(40),
    description: z.string().optional(),
    page: z.string().optional(),
    flows: z
      .array(z.lazy(() => PersonaManifestAuthModeSchema))
      .min(1)
      .max(4)
      .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length)
      .optional(),
  })
  .strict() as z.ZodType<PersonaManifestAuthSpec>;
export const PersonaManifestUpgradeSpecSchema: z.ZodType<PersonaManifestUpgradeSpec> = z
  .object({
    backup: z.union([z.literal("auto"), z.literal("required")]).optional(),
    prepare: z.boolean().optional(),
    health_check: z.boolean().optional(),
  })
  .strict() as z.ZodType<PersonaManifestUpgradeSpec>;
export const PersonaManifestDependencySchema: z.ZodType<PersonaManifestDependency> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    version: z.lazy(() => PersonaManifestVersionRangeSchema).optional(),
  })
  .strict() as z.ZodType<PersonaManifestDependency>;
export const PersonaManifestExportsSchema: z.ZodType<PersonaManifestExports> = z
  .object({
    extension_points: z
      .array(z.lazy(() => PersonaManifestExportedPointSchema))
      .min(1)
      .max(16),
  })
  .strict() as z.ZodType<PersonaManifestExports>;
export const PersonaManifestExportedPointSchema: z.ZodType<PersonaManifestExportedPoint> = z
  .object({
    id: z.string().regex(new RegExp("^[a-z][a-z0-9_]{0,31}$")),
    version: z.number().int().min(1),
    description: z.string().optional(),
    schema: z.unknown().optional(),
  })
  .strict() as z.ZodType<PersonaManifestExportedPoint>;
export const PersonaManifestPackMemberSchema: z.ZodType<PersonaManifestPackMember> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    market: z.string().optional(),
    version: z.lazy(() => PersonaManifestVersionRangeSchema).optional(),
  })
  .strict() as z.ZodType<PersonaManifestPackMember>;
export const PersonaManifestEnginesSchema: z.ZodType<PersonaManifestEngines> = z
  .object({
    persona: z
      .string()
      .regex(new RegExp("^(\\s*(>=|<)\\+?0*[1-9][0-9]*(\\s+(>=|<)\\+?0*[1-9][0-9]*)*\\s*)?$"))
      .optional(),
    extension_protocol: z.literal(1).optional(),
    plugin_protocol: z.literal(1).optional(),
  })
  .strict() as z.ZodType<PersonaManifestEngines>;
export const PersonaManifestRuntimeSchema: z.ZodType<PersonaManifestRuntime> = z
  .object({
    mode: z.union([z.literal("process"), z.literal("deno")]).optional(),
    source: z.lazy(() => PersonaManifestSourceRuntimeSchema).optional(),
    command: z.lazy(() => PersonaManifestCommandSchema).optional(),
    args: z.array(z.string()).optional(),
    env: z
      .object({})
      .catchall(z.string())
      .refine((v) =>
        Object.keys(v).every(
          (k) => z.lazy(() => PersonaManifestEnvNameSchema).safeParse(k).success,
        ),
      )
      .optional(),
    rpc: z.union([z.literal("stdio"), z.literal("none")]).optional(),
    http: z.boolean().optional(),
    resources: z.lazy(() => PersonaManifestResourcesSchema).optional(),
  })
  .strict()
  .and(
    z
      .union([
        z
          .object({ mode: z.union([z.literal("process")]).optional(), command: z.unknown() })
          .passthrough()
          .refine((v) => ["command"].every((k) => Object.hasOwn(v, k)))
          .refine(
            (v) =>
              !z
                .object({ source: z.unknown() })
                .passthrough()
                .refine((v) => ["source"].every((k) => Object.hasOwn(v, k)))
                .safeParse(v).success,
          ),
        z
          .object({
            mode: z.literal("deno"),
            rpc: z.literal("stdio").optional(),
            http: z.literal(false).optional(),
            source: z.unknown(),
          })
          .passthrough()
          .refine((v) => ["mode", "source"].every((k) => Object.hasOwn(v, k)))
          .refine(
            (v) =>
              !z
                .union([
                  z
                    .object({ command: z.unknown() })
                    .passthrough()
                    .refine((v) => ["command"].every((k) => Object.hasOwn(v, k))),
                  z
                    .object({ args: z.unknown() })
                    .passthrough()
                    .refine((v) => ["args"].every((k) => Object.hasOwn(v, k))),
                  z
                    .object({ env: z.unknown() })
                    .passthrough()
                    .refine((v) => ["env"].every((k) => Object.hasOwn(v, k))),
                ])
                .safeParse(v).success,
          ),
      ])
      .refine(
        (v) =>
          [
            z
              .object({ mode: z.union([z.literal("process")]).optional(), command: z.unknown() })
              .passthrough()
              .refine((v) => ["command"].every((k) => Object.hasOwn(v, k)))
              .refine(
                (v) =>
                  !z
                    .object({ source: z.unknown() })
                    .passthrough()
                    .refine((v) => ["source"].every((k) => Object.hasOwn(v, k)))
                    .safeParse(v).success,
              ),
            z
              .object({
                mode: z.literal("deno"),
                rpc: z.literal("stdio").optional(),
                http: z.literal(false).optional(),
                source: z.unknown(),
              })
              .passthrough()
              .refine((v) => ["mode", "source"].every((k) => Object.hasOwn(v, k)))
              .refine(
                (v) =>
                  !z
                    .union([
                      z
                        .object({ command: z.unknown() })
                        .passthrough()
                        .refine((v) => ["command"].every((k) => Object.hasOwn(v, k))),
                      z
                        .object({ args: z.unknown() })
                        .passthrough()
                        .refine((v) => ["args"].every((k) => Object.hasOwn(v, k))),
                      z
                        .object({ env: z.unknown() })
                        .passthrough()
                        .refine((v) => ["env"].every((k) => Object.hasOwn(v, k))),
                    ])
                    .safeParse(v).success,
              ),
          ].filter((s) => s.safeParse(v).success).length === 1,
      ),
  )
  .and(
    z
      .object({
        command: z
          .union([
            z.lazy(() => PersonaManifestPackagePathSchema),
            z
              .object({})
              .catchall(z.lazy(() => PersonaManifestPackagePathSchema))
              .refine((v) => Object.keys(v).length >= 1)
              .refine((v) =>
                Object.keys(v).every(
                  (k) =>
                    z
                      .unknown()
                      .refine(
                        (v) => typeof v !== "string" || new RegExp("^[a-z0-9]+-[a-z0-9]+$").test(v),
                      )
                      .safeParse(k).success,
                ),
              ),
          ])
          .optional(),
      })
      .passthrough(),
  )
  .and(
    z.union([
      z.object({ rpc: z.literal("stdio").optional() }).passthrough(),
      z.object({ http: z.literal(true) }).passthrough(),
    ]),
  ) as z.ZodType<PersonaManifestRuntime>;
export const PersonaManifestPackagePathSchema: z.ZodType<PersonaManifestPackagePath> = z
  .string()
  .min(1)
  .refine(
    (v) =>
      !z
        .unknown()
        .refine(
          (v) => typeof v !== "string" || new RegExp("^/|\\\\|(^|/)\\.\\.?(/|$)|//|/$").test(v),
        )
        .safeParse(v).success,
  ) as z.ZodType<PersonaManifestPackagePath>;
export const PersonaManifestEnvNameSchema: z.ZodType<PersonaManifestEnvName> = z
  .string()
  .regex(new RegExp("^[A-Za-z_][A-Za-z0-9_]*$"))
  .refine(
    (v) =>
      !z
        .unknown()
        .refine((v) => typeof v !== "string" || new RegExp("^(PERSONA_|LD_|DYLD_)").test(v))
        .safeParse(v).success,
  ) as z.ZodType<PersonaManifestEnvName>;
export const PersonaManifestSourceRuntimeSchema: z.ZodType<PersonaManifestSourceRuntime> = z
  .object({
    entry: z.string().regex(new RegExp("^[a-zA-Z0-9_/-]+\\.tsx?$")),
    bundle: z.string().regex(new RegExp("^[a-zA-Z0-9_/-]+\\.mjs$")),
    sha256: z.string().regex(new RegExp("^[0-9a-f]{64}$")),
  })
  .strict() as z.ZodType<PersonaManifestSourceRuntime>;
export const PersonaManifestResourcesSchema: z.ZodType<PersonaManifestResources> = z
  .object({
    memory_mb: z.number().int().min(64).max(8192).optional(),
    cpu_percent: z.number().int().min(10).max(800).optional(),
  })
  .strict() as z.ZodType<PersonaManifestResources>;
export const PersonaManifestCommandSchema: z.ZodType<PersonaManifestCommand> = z
  .union([z.string().min(1), z.object({}).catchall(z.string())])
  .refine(
    (v) =>
      [z.string().min(1), z.object({}).catchall(z.string())].filter((s) => s.safeParse(v).success)
        .length === 1,
  ) as z.ZodType<PersonaManifestCommand>;
export const PersonaManifestNodeRuntimeSchema: z.ZodType<PersonaManifestNodeRuntime> = z
  .object({
    command: z.lazy(() => PersonaManifestCommandSchema),
    args: z.array(z.string()).optional(),
    env: z
      .object({})
      .catchall(z.string())
      .refine((v) =>
        Object.keys(v).every(
          (k) => z.lazy(() => PersonaManifestEnvNameSchema).safeParse(k).success,
        ),
      )
      .optional(),
    machines: z.string().min(1),
    rpc: z.union([z.literal("stdio"), z.literal("none")]).optional(),
    http: z.boolean().optional(),
    keep_running: z.union([z.literal("lease"), z.literal("always")]).optional(),
    secrets: z.array(z.string()).optional(),
    permissions: z.lazy(() => PersonaManifestNodePermissionsSchema).optional(),
  })
  .strict()
  .and(
    z
      .object({
        command: z
          .object({})
          .catchall(
            z
              .lazy(() => PersonaManifestPackagePathSchema)
              .and(z.unknown().refine((v) => !z.literal("personad").safeParse(v).success)),
          )
          .refine((v) => Object.keys(v).length >= 1)
          .refine((v) =>
            Object.keys(v).every(
              (k) =>
                z
                  .unknown()
                  .refine(
                    (v) =>
                      typeof v !== "string" || new RegExp("^(darwin|linux)-[a-z0-9]+$").test(v),
                  )
                  .safeParse(k).success,
            ),
          )
          .optional(),
      })
      .passthrough(),
  )
  .and(
    z.union([
      z.object({ rpc: z.literal("stdio").optional() }).passthrough(),
      z.object({ http: z.literal(true) }).passthrough(),
    ]),
  ) as z.ZodType<PersonaManifestNodeRuntime>;
export const PersonaManifestNodePermissionsSchema: z.ZodType<PersonaManifestNodePermissions> = z
  .object({
    network: z.array(z.lazy(() => PersonaManifestHostSchema)).optional(),
    files: z.boolean().optional(),
    macos_privacy: z.boolean().optional(),
  })
  .strict() as z.ZodType<PersonaManifestNodePermissions>;
export const PersonaManifestSecretSpecSchema: z.ZodType<PersonaManifestSecretSpec> = z
  .object({
    name: z.string().regex(new RegExp("^[a-z][a-z0-9_]{0,31}$")),
    title: z.string().min(1).regex(new RegExp("\\S")),
    description: z.string().optional(),
    section: z
      .union([
        z.literal(""),
        z.literal("connection"),
        z.literal("channel"),
        z.literal("inbox"),
        z.literal("advanced"),
      ])
      .optional(),
    required: z.boolean().optional(),
    hint: z.union([z.literal("last4")]).optional(),
  })
  .strict() as z.ZodType<PersonaManifestSecretSpec>;
export const PersonaManifestSetupGuideSpecSchema: z.ZodType<PersonaManifestSetupGuideSpec> = z
  .object({
    title: z.string().min(1).max(120).regex(new RegExp("\\S")),
    summary: z.string().max(500).optional(),
    steps: z
      .array(z.lazy(() => PersonaManifestSetupGuideStepSchema))
      .min(1)
      .max(10),
  })
  .strict() as z.ZodType<PersonaManifestSetupGuideSpec>;
export const PersonaManifestSetupGuideStepSchema: z.ZodType<PersonaManifestSetupGuideStep> = z
  .object({
    title: z.string().min(1).max(120).regex(new RegExp("\\S")),
    description: z.string().max(1000).optional(),
    url: z
      .string()
      .max(2048)
      .regex(
        new RegExp(
          "^https://[^\\x00-\\x20\\x7f:/?#@\\\\][^\\x00-\\x20\\x7f/?#@\\\\]*([/?#][^\\x00-\\x20\\x7f\\\\]*)?$",
        ),
      )
      .optional(),
    link_label: z.string().max(80).optional(),
  })
  .strict() as z.ZodType<PersonaManifestSetupGuideStep>;
export const PersonaManifestPermissionsSchema: z.ZodType<PersonaManifestPermissions> = z
  .object({
    browser: z.lazy(() => PersonaManifestBrowserPermissionSchema).optional(),
    network: z.array(z.lazy(() => PersonaManifestNetworkEntrySchema)).optional(),
    hub_api: z.boolean().optional(),
    hub: z
      .array(
        z
          .string()
          .regex(
            new RegExp(
              "^(kb\\.read|kb\\.write|kb\\.put_speaker_turns|kb\\.read_recording_audio|kb\\.regenerate_recap|kb\\.import_status|sent\\.read|inbox\\.read|inbox\\.write|agents\\.read|agents\\.attention|agents\\.control|agents\\.archive_idle|agents\\.permission_mode|machines\\.read|machines\\.pair|launchers\\.read|browser\\.run|notify|push\\.grading|assistant\\.ask|spaces|assistant\\.read|assistant\\.memory\\.read|assistant\\.entries\\.read|assistant\\.entries\\.write|style\\.read|style\\.write|todos\\.read|todos\\.write|tasks\\.schedule|decisions\\.raise|bots\\.feishu\\.identity|bots\\.feishu\\.handoff|leaders\\.read|leaders\\.write|assistant\\.dispatch_policy|assistant\\.start_defaults|dispatch.guard|models|transcription|market\\.refresh_own|assistant\\.events|conversations\\.quiet_write|lark\\.messages\\.read|health\\.archive\\.read|extensions\\.call:[a-z0-9][a-z0-9_-]{0,31}|device\\.relay:[a-z0-9][a-z0-9_-]{0,31})$",
            ),
          ),
      )
      .optional(),
    launcher_keys: z.boolean().optional(),
    gh_login: z.boolean().optional(),
    usage_gateways: z.boolean().optional(),
    agent_runtimes: z.boolean().optional(),
    routine_facts: z.boolean().optional(),
    meeting_audio: z.boolean().optional(),
    error_reports: z.boolean().optional(),
    storage: z.lazy(() => PersonaManifestStoragePermissionSchema).optional(),
    auth_relay: z.boolean().optional(),
  })
  .strict() as z.ZodType<PersonaManifestPermissions>;
export const PersonaManifestBrowserPermissionSchema: z.ZodType<PersonaManifestBrowserPermission> = z
  .object({
    sites: z
      .array(
        z
          .string()
          .regex(
            new RegExp(
              "^[Hh][Tt][Tt][Pp][Ss]://(([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)*[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?|\\[[0-9A-Fa-f:.]+\\])(:(443|([1-9][0-9]{0,3})|([1-5][0-9]{4})|(6[0-4][0-9]{3})|(65[0-4][0-9]{2})|(655[0-2][0-9])|(6553[0-5])))?/?$",
            ),
          ),
      )
      .min(1)
      .max(64)
      .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length),
  })
  .strict() as z.ZodType<PersonaManifestBrowserPermission>;
export const PersonaManifestStoragePermissionSchema: z.ZodType<PersonaManifestStoragePermission> = z
  .object({
    keys: z.array(z.string().min(1).max(128)).max(128).optional(),
    patterns: z.array(z.string().min(2).max(128)).max(32).optional(),
    queues: z.boolean().optional(),
    blobs: z.boolean().optional(),
  })
  .strict() as z.ZodType<PersonaManifestStoragePermission>;
export const PersonaManifestContributesSchema: z.ZodType<PersonaManifestContributes> = z
  .object({
    connectors: z
      .array(z.lazy(() => PersonaManifestConnectorItemSchema))
      .min(1)
      .optional(),
    voice: z
      .array(z.lazy(() => PersonaManifestNamedItemSchema))
      .min(1)
      .optional(),
    transcription: z
      .array(z.lazy(() => PersonaManifestNamedItemSchema))
      .min(1)
      .optional(),
    meeting_audio: z
      .array(z.lazy(() => PersonaManifestMeetingAudioItemSchema))
      .min(1)
      .optional(),
    speech: z
      .array(z.lazy(() => PersonaManifestNamedItemSchema))
      .min(1)
      .optional(),
    computer: z
      .array(z.lazy(() => PersonaManifestNamedItemSchema))
      .min(1)
      .optional(),
    browser: z
      .array(z.lazy(() => PersonaManifestNamedItemSchema))
      .min(1)
      .optional(),
    iphone: z
      .array(z.lazy(() => PersonaManifestNamedItemSchema))
      .min(1)
      .optional(),
    quota: z
      .array(z.lazy(() => PersonaManifestQuotaItemSchema))
      .min(1)
      .optional(),
    usage: z
      .array(z.lazy(() => PersonaManifestUsageItemSchema))
      .min(1)
      .optional(),
    providers: z
      .array(z.lazy(() => PersonaManifestProviderItemSchema))
      .min(1)
      .optional(),
    model_channels: z
      .array(z.lazy(() => PersonaManifestModelChannelItemSchema))
      .min(1)
      .optional(),
    api: z
      .array(z.lazy(() => PersonaManifestAPIItemSchema))
      .min(1)
      .optional(),
    assistant: z
      .array(z.lazy(() => PersonaManifestAssistantItemSchema))
      .min(1)
      .optional(),
    mcp_servers: z
      .array(z.lazy(() => PersonaManifestMCPServerItemSchema))
      .min(1)
      .optional(),
    mcp_tools: z
      .array(z.lazy(() => PersonaManifestMCPToolItemSchema))
      .min(1)
      .max(16)
      .optional(),
    prompt_sections: z
      .array(z.lazy(() => PersonaManifestPromptSectionItemSchema))
      .min(1)
      .max(3)
      .optional(),
    ui: z
      .array(z.lazy(() => PersonaManifestUIItemSchema))
      .min(1)
      .optional(),
    track_kinds: z
      .array(z.lazy(() => PersonaManifestTrackKindItemSchema))
      .min(1)
      .optional(),
    agent_sources: z
      .array(z.lazy(() => PersonaManifestAgentSourceItemSchema))
      .min(1)
      .optional(),
    channel: z
      .array(z.lazy(() => PersonaManifestChannelItemSchema))
      .min(1)
      .optional(),
    events: z
      .array(z.lazy(() => PersonaManifestEventsItemSchema))
      .min(1)
      .optional(),
    shortcuts: z
      .array(z.lazy(() => PersonaManifestShortcutItemSchema))
      .min(1)
      .optional(),
    skills: z
      .array(z.lazy(() => PersonaManifestSkillItemSchema))
      .min(1)
      .optional(),
    prompts: z
      .array(z.lazy(() => PersonaManifestPromptItemSchema))
      .min(1)
      .optional(),
    themes: z
      .array(z.lazy(() => PersonaManifestThemeItemSchema))
      .min(1)
      .optional(),
    looks: z
      .array(z.lazy(() => PersonaManifestLookItemSchema))
      .min(1)
      .optional(),
    triage_templates: z
      .array(z.lazy(() => PersonaManifestTriageTemplateItemSchema))
      .min(1)
      .optional(),
    agent_filters: z
      .array(z.lazy(() => PersonaManifestAgentFilterItemSchema))
      .min(1)
      .optional(),
    tunnels: z
      .array(z.lazy(() => PersonaManifestTunnelItemSchema))
      .min(1)
      .optional(),
    routine_facts: z
      .array(z.lazy(() => PersonaManifestRoutineFactsItemSchema))
      .min(1)
      .optional(),
    schedules: z
      .array(z.lazy(() => PersonaManifestScheduleItemSchema))
      .min(1)
      .max(8)
      .optional(),
    notification_categories: z
      .array(z.lazy(() => PersonaManifestNotificationCategoryItemSchema))
      .min(1)
      .max(16)
      .optional(),
    inbox_scopes: z
      .array(z.lazy(() => PersonaManifestInboxScopeItemSchema))
      .min(1)
      .optional(),
    error_reports: z
      .array(z.lazy(() => PersonaManifestErrorReportsItemSchema))
      .min(1)
      .optional(),
    auth_relay: z
      .array(z.lazy(() => PersonaManifestAuthRelayItemSchema))
      .min(1)
      .optional(),
    secret_providers: z
      .array(z.lazy(() => PersonaManifestSecretProviderItemSchema))
      .min(1)
      .optional(),
    repository_providers: z
      .array(z.lazy(() => PersonaManifestRepositoryProviderItemSchema))
      .min(1)
      .optional(),
    text_lookup: z
      .array(z.lazy(() => PersonaManifestTextLookupItemSchema))
      .min(1)
      .optional(),
    memory_sources: z
      .array(z.lazy(() => PersonaManifestMemorySourceItemSchema))
      .min(1)
      .max(1)
      .optional(),
    disk_offload: z
      .array(z.lazy(() => PersonaManifestDiskOffloadItemSchema))
      .min(1)
      .optional(),
    web_shells: z
      .array(z.lazy(() => PersonaManifestWebShellItemSchema))
      .min(1)
      .optional(),
    web_surfaces: z
      .array(z.lazy(() => PersonaManifestWebSurfaceItemSchema))
      .min(1)
      .optional(),
    cloud_hosts: z
      .array(z.lazy(() => PersonaManifestCloudHostItemSchema))
      .min(1)
      .optional(),
    code_intelligence: z
      .array(z.lazy(() => PersonaManifestCodeIntelligenceItemSchema))
      .min(1)
      .optional(),
    messaging: z
      .array(z.lazy(() => PersonaMessagingMessagingItemSchema))
      .min(1)
      .optional(),
  })
  .passthrough()
  .refine((v) => Object.keys(v).length >= 1) as z.ZodType<PersonaManifestContributes>;
export const PersonaManifestSkillItemSchema: z.ZodType<PersonaManifestSkillItem> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    title: z.string().max(40).optional(),
    dir: z.string(),
    source: z.lazy(() => PersonaManifestContentSourceSchema).optional(),
    programs: z
      .object({})
      .catchall(
        z
          .object({})
          .catchall(
            z
              .lazy(() => PersonaManifestPackagePathSchema)
              .and(z.unknown().refine((v) => !z.literal("personad").safeParse(v).success)),
          )
          .refine((v) => Object.keys(v).length >= 1)
          .refine((v) =>
            Object.keys(v).every(
              (k) =>
                z
                  .unknown()
                  .refine(
                    (v) =>
                      typeof v !== "string" ||
                      new RegExp("^(darwin|linux|windows)-[a-z0-9]+$").test(v),
                  )
                  .safeParse(k).success,
            ),
          ),
      )
      .refine((v) => Object.keys(v).length >= 1)
      .refine((v) => Object.keys(v).length <= 2)
      .refine((v) =>
        Object.keys(v).every(
          (k) => z.lazy(() => PersonaManifestSkillProgramNameSchema).safeParse(k).success,
        ),
      )
      .optional(),
    agents: z.boolean().optional(),
  })
  .strict()
  .and(
    z.union([
      z.unknown().refine(
        (v) =>
          !z
            .object({ programs: z.unknown() })
            .passthrough()
            .refine((v) => ["programs"].every((k) => Object.hasOwn(v, k)))
            .safeParse(v).success,
      ),
      z.unknown().refine(
        (v) =>
          !z
            .object({ source: z.literal("data") })
            .passthrough()
            .safeParse(v).success,
      ),
    ]),
  )
  .and(
    z.union([
      z.unknown().refine(
        (v) =>
          !z
            .object({ agents: z.literal(true) })
            .passthrough()
            .safeParse(v).success,
      ),
      z.unknown().refine(
        (v) =>
          !z
            .object({ source: z.literal("data") })
            .passthrough()
            .safeParse(v).success,
      ),
    ]),
  ) as z.ZodType<PersonaManifestSkillItem>;
export const PersonaManifestSkillProgramNameSchema: z.ZodType<PersonaManifestSkillProgramName> = z
  .string()
  .regex(new RegExp("^[a-z][a-z0-9-]{0,31}$"))
  .refine(
    (v) =>
      !z
        .unknown()
        .refine(
          (v) =>
            typeof v !== "string" || new RegExp("^(con|prn|aux|nul|com[0-9]|lpt[0-9])$").test(v),
        )
        .safeParse(v).success,
  ) as z.ZodType<PersonaManifestSkillProgramName>;
export const PersonaManifestWebShellIDSchema: z.ZodType<PersonaManifestWebShellID> = z
  .string()
  .regex(new RegExp("^[a-z0-9][a-z0-9_-]{0,31}$")) as z.ZodType<PersonaManifestWebShellID>;
export const PersonaManifestWebShellItemSchema: z.ZodType<PersonaManifestWebShellItem> = z
  .object({
    id: z.lazy(() => PersonaManifestWebShellIDSchema),
    name: z.string().min(1).max(40),
    description: z.string().max(200).optional(),
    dir: z.string(),
  })
  .strict() as z.ZodType<PersonaManifestWebShellItem>;
export const PersonaManifestWebSurfaceIDSchema: z.ZodType<PersonaManifestWebSurfaceID> = z
  .string()
  .regex(new RegExp("^[a-z0-9][a-z0-9_-]{0,31}$")) as z.ZodType<PersonaManifestWebSurfaceID>;
export const PersonaManifestWebSurfaceItemSchema: z.ZodType<PersonaManifestWebSurfaceItem> = z
  .object({
    id: z.lazy(() => PersonaManifestWebSurfaceIDSchema),
    name: z.string().min(1).max(40),
    description: z.string().max(200).optional(),
    dir: z
      .string()
      .regex(new RegExp("^[A-Za-z0-9_-][A-Za-z0-9_.-]*(/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$")),
  })
  .strict() as z.ZodType<PersonaManifestWebSurfaceItem>;
export const PersonaManifestContentSourceSchema: z.ZodType<PersonaManifestContentSource> = z.union([
  z.literal("package"),
  z.literal("data"),
]) as z.ZodType<PersonaManifestContentSource>;
export const PersonaManifestPromptKindSchema: z.ZodType<PersonaManifestPromptKind> = z.union([
  z.literal("instructions"),
  z.literal("quick"),
  z.literal("project_context"),
  z.literal("inbox_context"),
]) as z.ZodType<PersonaManifestPromptKind>;
export const PersonaManifestPromptItemSchema: z.ZodType<PersonaManifestPromptItem> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    kind: z.lazy(() => PersonaManifestPromptKindSchema),
    source: z.lazy(() => PersonaManifestContentSourceSchema).optional(),
    file: z.string().optional(),
    dir: z.string().optional(),
    never_quote: z.string().optional(),
    title: z.string().max(40).optional(),
    text: z.string().max(4000).optional(),
  })
  .strict() as z.ZodType<PersonaManifestPromptItem>;
export const PersonaManifestThemeColorsSchema: z.ZodType<PersonaManifestThemeColors> = z
  .object({
    accent: z.lazy(() => PersonaManifestHexColorSchema),
    positive: z.lazy(() => PersonaManifestHexColorSchema).optional(),
    caution: z.lazy(() => PersonaManifestHexColorSchema).optional(),
    danger: z.lazy(() => PersonaManifestHexColorSchema).optional(),
    ai: z.lazy(() => PersonaManifestHexColorSchema).optional(),
  })
  .strict() as z.ZodType<PersonaManifestThemeColors>;
export const PersonaManifestHexColorSchema: z.ZodType<PersonaManifestHexColor> = z
  .string()
  .regex(new RegExp("^#[0-9A-Fa-f]{6}$")) as z.ZodType<PersonaManifestHexColor>;
export const PersonaManifestThemeItemSchema: z.ZodType<PersonaManifestThemeItem> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    name: z.string().min(1).max(20),
    light: z.lazy(() => PersonaManifestThemeColorsSchema),
    dark: z.lazy(() => PersonaManifestThemeColorsSchema),
    tokens: z.lazy(() => PersonaManifestThemeTokensSchema).optional(),
  })
  .strict() as z.ZodType<PersonaManifestThemeItem>;
export const PersonaManifestThemeTokensSchema: z.ZodType<PersonaManifestThemeTokens> = z
  .object({
    colors: z.lazy(() => PersonaManifestThemeTokenColorsSchema).optional(),
    radii: z.lazy(() => PersonaManifestThemeTokenRadiiSchema).optional(),
    shadow: z.lazy(() => PersonaManifestThemeShadowSchema).optional(),
    border_strength: z.lazy(() => PersonaManifestThemeBorderStrengthSchema).optional(),
    density: z.lazy(() => PersonaManifestThemeDensitySchema).optional(),
    typography: z.lazy(() => PersonaManifestThemeTypographySchema).optional(),
    bubble_style: z.lazy(() => PersonaManifestThemeBubbleStyleSchema).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length >= 1) as z.ZodType<PersonaManifestThemeTokens>;
export const PersonaManifestThemeTokenColorsSchema: z.ZodType<PersonaManifestThemeTokenColors> = z
  .object({
    light: z.lazy(() => PersonaManifestThemeTokenPaletteSchema),
    dark: z.lazy(() => PersonaManifestThemeTokenPaletteSchema),
  })
  .strict() as z.ZodType<PersonaManifestThemeTokenColors>;
export const PersonaManifestThemeTokenPaletteSchema: z.ZodType<PersonaManifestThemeTokenPalette> = z
  .object({
    content: z.lazy(() => PersonaManifestThemeTextSurfaceSchema),
    bubble: z.lazy(() => PersonaManifestThemeTextSurfaceSchema).optional(),
  })
  .strict() as z.ZodType<PersonaManifestThemeTokenPalette>;
export const PersonaManifestThemeTextSurfaceSchema: z.ZodType<PersonaManifestThemeTextSurface> = z
  .object({
    surface: z.lazy(() => PersonaManifestHexColorSchema),
    text: z.lazy(() => PersonaManifestHexColorSchema),
    muted_text: z.lazy(() => PersonaManifestHexColorSchema).optional(),
  })
  .strict() as z.ZodType<PersonaManifestThemeTextSurface>;
export const PersonaManifestThemeTokenRadiiSchema: z.ZodType<PersonaManifestThemeTokenRadii> = z
  .object({ panel: z.number().int().min(0).max(24), bubble: z.number().int().min(0).max(24) })
  .strict() as z.ZodType<PersonaManifestThemeTokenRadii>;
export const PersonaManifestThemeShadowSchema: z.ZodType<PersonaManifestThemeShadow> = z.union([
  z.literal("none"),
  z.literal("subtle"),
  z.literal("raised"),
]) as z.ZodType<PersonaManifestThemeShadow>;
export const PersonaManifestThemeBorderStrengthSchema: z.ZodType<PersonaManifestThemeBorderStrength> =
  z.union([
    z.literal("subtle"),
    z.literal("standard"),
    z.literal("strong"),
  ]) as z.ZodType<PersonaManifestThemeBorderStrength>;
export const PersonaManifestThemeDensitySchema: z.ZodType<PersonaManifestThemeDensity> = z.union([
  z.literal("compact"),
  z.literal("comfortable"),
  z.literal("spacious"),
]) as z.ZodType<PersonaManifestThemeDensity>;
export const PersonaManifestThemeTypographySchema: z.ZodType<PersonaManifestThemeTypography> =
  z.union([
    z.literal("system"),
    z.literal("sans"),
    z.literal("serif"),
  ]) as z.ZodType<PersonaManifestThemeTypography>;
export const PersonaManifestThemeBubbleStyleSchema: z.ZodType<PersonaManifestThemeBubbleStyle> =
  z.union([
    z.literal("filled"),
    z.literal("outlined"),
    z.literal("plain"),
  ]) as z.ZodType<PersonaManifestThemeBubbleStyle>;
export const PersonaManifestLookIDSchema: z.ZodType<PersonaManifestLookID> = z
  .string()
  .regex(new RegExp("^[a-z0-9][a-z0-9-]{0,31}$")) as z.ZodType<PersonaManifestLookID>;
export const PersonaManifestBuiltinLookSchema: z.ZodType<PersonaManifestBuiltinLook> = z.union([
  z.literal("persona"),
]) as z.ZodType<PersonaManifestBuiltinLook>;
export const PersonaManifestLookTextsSchema: z.ZodType<PersonaManifestLookTexts> = z
  .object({})
  .catchall(z.string().min(1).max(40)) as z.ZodType<PersonaManifestLookTexts>;
export const PersonaManifestLookAvatarDarkSchema: z.ZodType<PersonaManifestLookAvatarDark> = z
  .object({ sizes: z.object({}).catchall(z.string()).optional(), svg: z.string().optional() })
  .strict() as z.ZodType<PersonaManifestLookAvatarDark>;
export const PersonaManifestLookAvatarSchema: z.ZodType<PersonaManifestLookAvatar> = z
  .object({
    sizes: z.object({}).catchall(z.string()),
    svg: z.string().optional(),
    safe: z.number().min(0).max(1).optional(),
    dark: z.lazy(() => PersonaManifestLookAvatarDarkSchema).optional(),
  })
  .strict() as z.ZodType<PersonaManifestLookAvatar>;
export const PersonaManifestLookPaletteSchema: z.ZodType<PersonaManifestLookPalette> = z
  .object({
    primary: z.lazy(() => PersonaManifestHexColorSchema).optional(),
    secondary: z.lazy(() => PersonaManifestHexColorSchema).optional(),
    accent: z.lazy(() => PersonaManifestHexColorSchema).optional(),
    bubble: z.lazy(() => PersonaManifestHexColorSchema).optional(),
    bubble_text: z.lazy(() => PersonaManifestHexColorSchema).optional(),
  })
  .strict() as z.ZodType<PersonaManifestLookPalette>;
export const PersonaManifestLookColorsSchema: z.ZodType<PersonaManifestLookColors> = z
  .object({
    light: z.lazy(() => PersonaManifestLookPaletteSchema).optional(),
    dark: z.lazy(() => PersonaManifestLookPaletteSchema).optional(),
  })
  .strict() as z.ZodType<PersonaManifestLookColors>;
export const PersonaManifestLookDotStateSchema: z.ZodType<PersonaManifestLookDotState> = z
  .object({ file: z.string(), fps: z.number().min(0).optional() })
  .strict() as z.ZodType<PersonaManifestLookDotState>;
export const PersonaManifestLookDotStatesSchema: z.ZodType<PersonaManifestLookDotStates> = z
  .object({
    idle: z.lazy(() => PersonaManifestLookDotStateSchema),
    thinking: z.lazy(() => PersonaManifestLookDotStateSchema).optional(),
    working: z.lazy(() => PersonaManifestLookDotStateSchema).optional(),
    needs_you: z.lazy(() => PersonaManifestLookDotStateSchema).optional(),
    offline: z.lazy(() => PersonaManifestLookDotStateSchema).optional(),
  })
  .strict() as z.ZodType<PersonaManifestLookDotStates>;
export const PersonaManifestLookDotSchema: z.ZodType<PersonaManifestLookDot> = z
  .object({
    size: z.number().int().min(16).max(512).optional(),
    states: z.lazy(() => PersonaManifestLookDotStatesSchema),
  })
  .strict() as z.ZodType<PersonaManifestLookDot>;
export const PersonaManifestLookItemSchema: z.ZodType<PersonaManifestLookItem> = z
  .object({
    id: z.lazy(() => PersonaManifestLookIDSchema),
    name: z.string().min(1).max(20),
    names: z.lazy(() => PersonaManifestLookTextsSchema).optional(),
    subtitle: z.string().max(40).optional(),
    subtitles: z.lazy(() => PersonaManifestLookTextsSchema).optional(),
    avatar: z.lazy(() => PersonaManifestLookAvatarSchema),
    colors: z.lazy(() => PersonaManifestLookColorsSchema).optional(),
    dot: z.lazy(() => PersonaManifestLookDotSchema).optional(),
    app_icon_fallback: z.lazy(() => PersonaManifestBuiltinLookSchema),
  })
  .strict() as z.ZodType<PersonaManifestLookItem>;
export const PersonaManifestTriageTemplateItemSchema: z.ZodType<PersonaManifestTriageTemplateItem> =
  z
    .object({
      id: z.lazy(() => PersonaManifestIDSchema),
      title: z.string().min(1).max(40),
      text: z.string().min(1).max(4000),
    })
    .strict() as z.ZodType<PersonaManifestTriageTemplateItem>;
export const PersonaManifestAuthRelayItemSchema: z.ZodType<PersonaManifestAuthRelayItem> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    name: z.string().min(1).max(80).optional(),
    hosts: z
      .array(z.lazy(() => PersonaManifestExactHostSchema))
      .min(1)
      .max(16)
      .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length),
    paths: z
      .array(z.string().max(256).regex(new RegExp("^/[^?#\\s]*$")))
      .min(1)
      .max(16)
      .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length),
  })
  .strict() as z.ZodType<PersonaManifestAuthRelayItem>;
export const PersonaManifestSecretProviderItemSchema: z.ZodType<PersonaManifestSecretProviderItem> =
  z
    .object({
      id: z.lazy(() => PersonaManifestIDSchema),
      name: z.string().min(1).max(80),
      schemes: z
        .array(
          z
            .string()
            .regex(new RegExp("^[a-z][a-z0-9+.-]{0,15}$"))
            .refine(
              (v) =>
                !z
                  .union([
                    z.literal("http"),
                    z.literal("https"),
                    z.literal("file"),
                    z.literal("data"),
                    z.literal("persona"),
                    z.literal("about"),
                    z.literal("javascript"),
                  ])
                  .safeParse(v).success,
            ),
        )
        .min(1)
        .max(4)
        .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length),
    })
    .strict() as z.ZodType<PersonaManifestSecretProviderItem>;
export const PersonaManifestRepositoryProviderItemSchema: z.ZodType<PersonaManifestRepositoryProviderItem> =
  z
    .object({
      id: z.lazy(() => PersonaManifestIDSchema),
      name: z
        .string()
        .min(1)
        .max(80)
        .regex(
          new RegExp(
            "^[^\\x00-\\x1f\\x7f-\\x9f]*[^\\x00-\\x20\\x7f-\\xa0  -     　][^\\x00-\\x1f\\x7f-\\x9f]*$",
          ),
        ),
      hosts: z
        .array(
          z
            .string()
            .max(253)
            .regex(
              new RegExp(
                "^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$",
              ),
            )
            .refine(
              (v) =>
                !z
                  .union([
                    z.union([
                      z.literal("github.com"),
                      z.literal("www.github.com"),
                      z.literal("api.github.com"),
                      z.literal("ssh.github.com"),
                      z.literal("gitlab.com"),
                      z.literal("altssh.gitlab.com"),
                    ]),
                    z
                      .unknown()
                      .refine(
                        (v) =>
                          typeof v !== "string" ||
                          new RegExp("(^|\\.)([0-9]+|0x[0-9a-f]*)$").test(v),
                      ),
                  ])
                  .safeParse(v).success,
            ),
        )
        .min(1)
        .max(16)
        .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length),
      link_kinds: z
        .array(z.lazy(() => PersonaManifestRepositoryLinkLabelSchema))
        .max(2)
        .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length)
        .refine((v) => !z.union([z.unknown(), z.unknown()]).safeParse(v).success)
        .optional(),
      capabilities: z
        .array(z.lazy(() => PersonaManifestRepositoryCapabilitySchema))
        .max(1)
        .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length)
        .optional(),
    })
    .strict() as z.ZodType<PersonaManifestRepositoryProviderItem>;
export const PersonaManifestTextLookupContributionIDSchema: z.ZodType<PersonaManifestTextLookupContributionID> =
  z
    .string()
    .regex(
      new RegExp("^[a-z0-9][a-z0-9_-]{0,63}$"),
    ) as z.ZodType<PersonaManifestTextLookupContributionID>;
export const PersonaManifestTextLookupItemSchema: z.ZodType<PersonaManifestTextLookupItem> = z
  .object({
    id: z.lazy(() => PersonaManifestTextLookupContributionIDSchema),
    name: z.string().min(1).max(80).optional(),
    languages: z
      .array(z.union([z.literal("en")]))
      .min(1)
      .max(1)
      .optional(),
  })
  .strict() as z.ZodType<PersonaManifestTextLookupItem>;
export const PersonaManifestCodeIntelligenceContributionIDSchema: z.ZodType<PersonaManifestCodeIntelligenceContributionID> =
  z
    .string()
    .regex(
      new RegExp("^[a-z0-9][a-z0-9_-]{0,63}$"),
    ) as z.ZodType<PersonaManifestCodeIntelligenceContributionID>;
export const PersonaManifestCodeIntelCapabilitySchema: z.ZodType<PersonaManifestCodeIntelCapability> =
  z.union([
    z.literal("definition"),
    z.literal("implementation"),
    z.literal("references"),
    z.literal("hover"),
    z.literal("symbols"),
    z.literal("workspace_symbols"),
    z.literal("call_hierarchy"),
  ]) as z.ZodType<PersonaManifestCodeIntelCapability>;
export const PersonaManifestCodeIntelligenceItemSchema: z.ZodType<PersonaManifestCodeIntelligenceItem> =
  z
    .object({
      id: z.lazy(() => PersonaManifestCodeIntelligenceContributionIDSchema),
      name: z.string().min(1).max(80).optional(),
      capabilities: z
        .array(z.lazy(() => PersonaManifestCodeIntelCapabilitySchema))
        .min(1)
        .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length),
      languages: z
        .array(z.string().regex(new RegExp("^[a-z0-9][a-z0-9_+.-]{0,31}$")))
        .min(1)
        .max(64)
        .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length)
        .optional(),
    })
    .strict() as z.ZodType<PersonaManifestCodeIntelligenceItem>;
export const PersonaManifestDiskOffloadItemSchema: z.ZodType<PersonaManifestDiskOffloadItem> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    name: z
      .string()
      .min(1)
      .max(40)
      .regex(
        new RegExp(
          "^[^\\x00-\\x1f\\x7f-\\x9f]*[^\\x00-\\x20\\x7f-\\xa0  -     　][^\\x00-\\x1f\\x7f-\\x9f]*$",
        ),
      ),
    kinds: z
      .array(z.lazy(() => PersonaManifestDiskOffloadKindSchema))
      .min(1)
      .max(3)
      .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length)
      .optional(),
    restore: z.boolean().optional(),
  })
  .strict() as z.ZodType<PersonaManifestDiskOffloadItem>;
export const PersonaManifestCloudHostItemSchema: z.ZodType<PersonaManifestCloudHostItem> = z
  .object({
    id: z.string().regex(new RegExp("^[a-z0-9][a-z0-9_-]{0,31}$")),
    name: z
      .string()
      .min(1)
      .max(40)
      .regex(
        new RegExp(
          "^[^\\x00-\\x1f\\x7f-\\x9f]*[^\\x00-\\x20\\x7f-\\xa0  -     　][^\\x00-\\x1f\\x7f-\\x9f]*$",
        ),
      ),
    vendor: z.lazy(() => PersonaManifestIDSchema),
    custom_actions: z
      .array(z.lazy(() => PersonaManifestCloudCustomActionSchema))
      .min(1)
      .max(8)
      .optional(),
  })
  .strict() as z.ZodType<PersonaManifestCloudHostItem>;
export const PersonaManifestCloudCustomActionSchema: z.ZodType<PersonaManifestCloudCustomAction> = z
  .object({
    id: z.string().regex(new RegExp("^[a-z0-9][a-z0-9_-]{0,31}$")),
    title: z
      .string()
      .min(1)
      .max(40)
      .regex(
        new RegExp(
          "^[^\\x00-\\x1f\\x7f-\\x9f]*[^\\x00-\\x20\\x7f-\\xa0  -     　][^\\x00-\\x1f\\x7f-\\x9f]*$",
        ),
      ),
    safety: z.lazy(() => PersonaManifestCloudSafetySchema),
    confirm: z
      .string()
      .min(1)
      .max(200)
      .regex(
        new RegExp(
          "^[^\\x00-\\x1f\\x7f-\\x9f]*[^\\x00-\\x20\\x7f-\\xa0  -     　][^\\x00-\\x1f\\x7f-\\x9f]*$",
        ),
      )
      .optional(),
  })
  .strict()
  .and(
    z.union([
      z.object({ safety: z.literal("read").optional() }).passthrough(),
      z
        .object({ confirm: z.unknown() })
        .passthrough()
        .refine((v) => ["confirm"].every((k) => Object.hasOwn(v, k))),
    ]),
  ) as z.ZodType<PersonaManifestCloudCustomAction>;
export const PersonaManifestCloudSafetySchema: z.ZodType<PersonaManifestCloudSafety> = z.union([
  z.literal("read"),
  z.literal("confirm"),
  z.literal("destructive"),
]) as z.ZodType<PersonaManifestCloudSafety>;
export const PersonaManifestDiskOffloadKindSchema: z.ZodType<PersonaManifestDiskOffloadKind> =
  z.union([
    z.literal("file"),
    z.literal("dir"),
    z.literal("app"),
  ]) as z.ZodType<PersonaManifestDiskOffloadKind>;
export const PersonaManifestMemorySourceItemSchema: z.ZodType<PersonaManifestMemorySourceItem> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    name: z
      .string()
      .min(1)
      .max(80)
      .regex(
        new RegExp(
          "^[^\\x00-\\x1f\\x7f-\\x9f]*[^\\x00-\\x20\\x7f-\\xa0  -     　][^\\x00-\\x1f\\x7f-\\x9f]*$",
        ),
      ),
  })
  .strict() as z.ZodType<PersonaManifestMemorySourceItem>;
export const PersonaManifestRepositoryCapabilitySchema: z.ZodType<PersonaManifestRepositoryCapability> =
  z.union([z.literal("pr_status")]) as z.ZodType<PersonaManifestRepositoryCapability>;
export const PersonaManifestRepositoryLinkLabelSchema: z.ZodType<PersonaManifestRepositoryLinkLabel> =
  z
    .object({
      kind: z.lazy(() => PersonaManifestRepositoryLinkKindSchema),
      label: z
        .string()
        .min(1)
        .max(24)
        .regex(
          new RegExp(
            "^[^\\x00-\\x1f\\x7f-\\x9f]*[^\\x00-\\x20\\x7f-\\xa0  -     　][^\\x00-\\x1f\\x7f-\\x9f]*$",
          ),
        ),
    })
    .strict() as z.ZodType<PersonaManifestRepositoryLinkLabel>;
export const PersonaManifestRepositoryLinkKindSchema: z.ZodType<PersonaManifestRepositoryLinkKind> =
  z.union([
    z.literal("issue"),
    z.literal("pull_request"),
  ]) as z.ZodType<PersonaManifestRepositoryLinkKind>;
export const PersonaManifestRoutineContributionIDSchema: z.ZodType<PersonaManifestRoutineContributionID> =
  z
    .string()
    .regex(
      new RegExp("^[a-z0-9][a-z0-9_-]{0,31}$"),
    ) as z.ZodType<PersonaManifestRoutineContributionID>;
export const PersonaManifestRoutineFactsItemSchema: z.ZodType<PersonaManifestRoutineFactsItem> = z
  .object({
    id: z.lazy(() => PersonaManifestRoutineContributionIDSchema),
    title: z.string().min(1).max(80),
  })
  .strict() as z.ZodType<PersonaManifestRoutineFactsItem>;
export const PersonaManifestMeetingAudioContributionIDSchema: z.ZodType<PersonaManifestMeetingAudioContributionID> =
  z
    .string()
    .regex(
      new RegExp("^[a-z0-9][a-z0-9_-]{0,31}$"),
    ) as z.ZodType<PersonaManifestMeetingAudioContributionID>;
export const PersonaManifestMeetingAudioItemSchema: z.ZodType<PersonaManifestMeetingAudioItem> = z
  .object({
    id: z.lazy(() => PersonaManifestMeetingAudioContributionIDSchema),
    name: z.string().min(1).max(80).optional(),
    kinds: z
      .array(z.string().regex(new RegExp("^[a-z0-9][a-z0-9_-]{0,31}$")))
      .min(1)
      .max(8)
      .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length),
  })
  .strict() as z.ZodType<PersonaManifestMeetingAudioItem>;
export const PersonaManifestScheduleContributionIDSchema: z.ZodType<PersonaManifestScheduleContributionID> =
  z
    .string()
    .regex(
      new RegExp("^[a-z0-9][a-z0-9_-]{0,31}$"),
    ) as z.ZodType<PersonaManifestScheduleContributionID>;
export const PersonaManifestScheduleItemSchema: z.ZodType<PersonaManifestScheduleItem> = z
  .object({
    id: z.lazy(() => PersonaManifestScheduleContributionIDSchema),
    title: z.string().min(1).max(80),
    every_minutes: z.number().int().min(5).max(10080).optional(),
    cron: z.string().min(1).max(120).optional(),
    durable: z.boolean().optional(),
  })
  .strict() as z.ZodType<PersonaManifestScheduleItem>;
export const PersonaManifestNotificationCategoryIDSchema: z.ZodType<PersonaManifestNotificationCategoryID> =
  z
    .string()
    .regex(
      new RegExp("^[a-z0-9][a-z0-9_-]{0,31}$"),
    ) as z.ZodType<PersonaManifestNotificationCategoryID>;
export const PersonaManifestNotificationPrioritySchema: z.ZodType<PersonaManifestNotificationPriority> =
  z.union([
    z.literal("P0"),
    z.literal("P1"),
    z.literal("P2"),
  ]) as z.ZodType<PersonaManifestNotificationPriority>;
export const PersonaManifestNotificationCategoryItemSchema: z.ZodType<PersonaManifestNotificationCategoryItem> =
  z
    .object({
      id: z.lazy(() => PersonaManifestNotificationCategoryIDSchema),
      title: z.string().min(1).max(40),
      priority: z.lazy(() => PersonaManifestNotificationPrioritySchema).optional(),
    })
    .strict() as z.ZodType<PersonaManifestNotificationCategoryItem>;
export const PersonaManifestInboxScopeContributionIDSchema: z.ZodType<PersonaManifestInboxScopeContributionID> =
  z
    .string()
    .regex(
      new RegExp("^[a-z0-9][a-z0-9_-]{0,31}$"),
    ) as z.ZodType<PersonaManifestInboxScopeContributionID>;
export const PersonaManifestInboxScopeItemSchema: z.ZodType<PersonaManifestInboxScopeItem> = z
  .object({
    id: z.lazy(() => PersonaManifestInboxScopeContributionIDSchema),
    name: z.string().min(1).max(40),
  })
  .strict() as z.ZodType<PersonaManifestInboxScopeItem>;
export const PersonaManifestErrorReportsItemSchema: z.ZodType<PersonaManifestErrorReportsItem> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    sources: z
      .array(z.lazy(() => PersonaProtocolErrorSourceSchema))
      .min(1)
      .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length)
      .optional(),
  })
  .strict() as z.ZodType<PersonaManifestErrorReportsItem>;
export const PersonaManifestTunnelItemSchema: z.ZodType<PersonaManifestTunnelItem> = z
  .object({ id: z.lazy(() => PersonaManifestIDSchema), name: z.string().min(1).max(40) })
  .strict() as z.ZodType<PersonaManifestTunnelItem>;
export const PersonaManifestAgentFilterItemSchema: z.ZodType<PersonaManifestAgentFilterItem> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    title: z.string().max(40).optional(),
    when: z.string().regex(new RegExp("^[A-Za-z_][A-Za-z0-9_]*$")).optional(),
    agents: z.array(z.union([z.literal("claude"), z.literal("codex")])).optional(),
    originators: z.array(z.string().min(1)).max(16).optional(),
    added_dirs: z.array(z.string().min(2)).max(16).optional(),
    first_message_prefixes: z.array(z.string().min(8).max(200)).max(16).optional(),
  })
  .strict() as z.ZodType<PersonaManifestAgentFilterItem>;
export const PersonaManifestConnectorWritePolicySchema: z.ZodType<PersonaManifestConnectorWritePolicy> =
  z
    .object({
      action: z.string().min(1),
      reversible: z.boolean().optional(),
      resource_arg: z.string().regex(new RegExp("^[a-z][a-z0-9_]{0,63}$")).optional(),
      ledger: z.union([z.literal("rulebook")]).optional(),
    })
    .strict() as z.ZodType<PersonaManifestConnectorWritePolicy>;
export const PersonaManifestConnectorItemSchema: z.ZodType<PersonaManifestConnectorItem> = z
  .object({
    id: z.string().regex(new RegExp("^[a-z][a-z0-9]*$")),
    name: z.string().min(1),
    capabilities: z.array(z.string()).min(1),
    hosts: z.array(z.string()).optional(),
    agent_tools: z.array(z.string()).optional(),
    unlisted: z.array(z.string()).optional(),
    confirm_always: z.array(z.string().min(1)).optional(),
    write_policies: z
      .array(z.lazy(() => PersonaManifestConnectorWritePolicySchema))
      .max(64)
      .optional(),
    poll_seconds: z.number().int().min(0).optional(),
    kinds: z.array(z.string()).optional(),
    kind_descriptions: z.object({}).catchall(z.string()).optional(),
    archive_sources: z
      .array(z.string().regex(new RegExp("^[a-z][a-z0-9]*$")))
      .max(4)
      .optional(),
    meta_description: z.string().max(4000).optional(),
    cli: z
      .string()
      .regex(new RegExp("^([a-z][a-z0-9-]{0,31})?$"))
      .refine(
        (v) =>
          !z
            .union([
              z.literal("personad"),
              z.literal("lark-cli"),
              z.literal("sh"),
              z.literal("bash"),
              z.literal("git"),
              z.literal("gh"),
              z.literal("curl"),
              z.literal("python3"),
              z.literal("node"),
              z.literal("claude"),
              z.literal("codex"),
            ])
            .safeParse(v).success,
      )
      .optional(),
    sends_as_user: z.boolean().optional(),
  })
  .strict() as z.ZodType<PersonaManifestConnectorItem>;
export const PersonaManifestTrackAttentionSchema: z.ZodType<PersonaManifestTrackAttention> = z
  .object({
    push_cap: z.union([z.literal("P0"), z.literal("P1"), z.literal("P2")]).optional(),
    deep_default: z.union([z.literal("quick"), z.literal("deep")]).optional(),
    enter_mode: z.union([z.literal("none"), z.literal("immersive")]).optional(),
  })
  .strict() as z.ZodType<PersonaManifestTrackAttention>;
export const PersonaManifestTrackSidebarSchema: z.ZodType<PersonaManifestTrackSidebar> = z
  .object({
    group: z.string().max(40).optional(),
    order: z.number().int().optional(),
    icon: z.string().regex(new RegExp("^[a-z][a-zA-Z0-9_]{0,63}$")).optional(),
  })
  .strict() as z.ZodType<PersonaManifestTrackSidebar>;
export const PersonaManifestTrackKindConfigSchema: z.ZodType<PersonaManifestTrackKindConfig> = z
  .object({
    schema: z.literal(1),
    template: z.union([z.literal("assistant"), z.literal("space"), z.literal("health")]),
    user_instructions: z.union([z.literal(""), z.literal("space_md")]).optional(),
    context: z.union([z.literal("engineering"), z.literal("track"), z.literal("none")]),
    default_categories: z.array(
      z.union([
        z.literal("health"),
        z.literal("finance"),
        z.literal("relationships"),
        z.literal("emotion"),
        z.literal("legal_id"),
      ]),
    ),
    tag_focus: z.array(
      z.union([
        z.literal("health"),
        z.literal("finance"),
        z.literal("relationships"),
        z.literal("emotion"),
        z.literal("legal_id"),
      ]),
    ),
    rhythms: z.array(z.object({}).passthrough()),
    attention: z.lazy(() => PersonaManifestTrackAttentionSchema),
    supervision: z.union([z.literal("leaders"), z.literal("routine"), z.literal("none")]),
    usage: z.array(z.object({}).passthrough()),
    assembly: z.union([z.literal("assistant"), z.literal("track")]),
    capture_target: z.boolean().optional(),
    channels: z.array(z.union([z.literal("topics"), z.literal("single")])),
    sidebar: z.lazy(() => PersonaManifestTrackSidebarSchema),
  })
  .strict() as z.ZodType<PersonaManifestTrackKindConfig>;
export const PersonaManifestTrackKindItemSchema: z.ZodType<PersonaManifestTrackKindItem> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    title: z.string().min(1).max(80),
    config: z.lazy(() => PersonaManifestTrackKindConfigSchema),
  })
  .strict() as z.ZodType<PersonaManifestTrackKindItem>;
export const PersonaManifestNamedItemSchema: z.ZodType<PersonaManifestNamedItem> = z
  .object({ id: z.lazy(() => PersonaManifestIDSchema), name: z.string().optional() })
  .strict() as z.ZodType<PersonaManifestNamedItem>;
export const PersonaManifestQuotaItemSchema: z.ZodType<PersonaManifestQuotaItem> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    name: z.string().min(1),
    hosts: z.array(z.lazy(() => PersonaManifestHostSchema)).optional(),
  })
  .strict() as z.ZodType<PersonaManifestQuotaItem>;
export const PersonaManifestUsageItemSchema: z.ZodType<PersonaManifestUsageItem> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    name: z.string().min(1),
    hosts: z.array(z.lazy(() => PersonaManifestHostSchema)).optional(),
    direct: z.boolean().optional(),
    remote_address: z.lazy(() => PersonaManifestIDSchema).optional(),
    remote_key: z.lazy(() => PersonaManifestIDSchema).optional(),
  })
  .strict() as z.ZodType<PersonaManifestUsageItem>;
export const PersonaManifestProviderItemSchema: z.ZodType<PersonaManifestProviderItem> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    name: z.string().min(1),
    description: z.string().optional(),
    kind: z.union([z.literal("launcher"), z.literal("api")]).optional(),
    api: z.union([z.literal("messages"), z.literal("responses")]).optional(),
    base_url: z.string().regex(new RegExp("^https?://([^/?#@\\s]*@)?[^/?#@\\s]+([/?#]|$)")),
    model: z.string().optional(),
    small_model: z.string().optional(),
    models: z.array(z.lazy(() => PersonaManifestProviderModelSchema)).optional(),
    dynamic_models: z.boolean().optional(),
    key_hint: z.string().optional(),
  })
  .strict() as z.ZodType<PersonaManifestProviderItem>;
export const PersonaManifestProviderModelSchema: z.ZodType<PersonaManifestProviderModel> = z
  .object({ id: z.string().min(1), name: z.string().optional() })
  .strict() as z.ZodType<PersonaManifestProviderModel>;
export const PersonaManifestModelChannelContributionIDSchema: z.ZodType<PersonaManifestModelChannelContributionID> =
  z
    .string()
    .regex(
      new RegExp("^[a-z][a-z0-9_-]{0,31}$"),
    ) as z.ZodType<PersonaManifestModelChannelContributionID>;
export const PersonaManifestModelChannelProtocolSchema: z.ZodType<PersonaManifestModelChannelProtocol> =
  z.union([
    z.literal("anthropic_messages"),
    z.literal("openai_responses"),
    z.literal("openai_chat"),
    z.literal("gemini_native"),
  ]) as z.ZodType<PersonaManifestModelChannelProtocol>;
export const PersonaManifestModelChannelCredentialModeSchema: z.ZodType<PersonaManifestModelChannelCredentialMode> =
  z.union([
    z.literal("hub_managed"),
    z.literal("none"),
  ]) as z.ZodType<PersonaManifestModelChannelCredentialMode>;
export const PersonaManifestModelChannelAuthModeSchema: z.ZodType<PersonaManifestModelChannelAuthMode> =
  z.union([
    z.literal("api_key"),
    z.literal("bearer"),
  ]) as z.ZodType<PersonaManifestModelChannelAuthMode>;
export const PersonaManifestModelChannelCredentialSchema: z.ZodType<PersonaManifestModelChannelCredential> =
  z
    .object({
      mode: z.lazy(() => PersonaManifestModelChannelCredentialModeSchema),
      required: z.boolean().optional(),
      auth: z.lazy(() => PersonaManifestModelChannelAuthModeSchema).optional(),
      allow_reference: z.boolean().optional(),
      key_hint: z.string().max(300).optional(),
    })
    .strict() as z.ZodType<PersonaManifestModelChannelCredential>;
export const PersonaManifestModelChannelStaticEndpointSchema: z.ZodType<PersonaManifestModelChannelStaticEndpoint> =
  z
    .object({
      protocol: z.lazy(() => PersonaManifestModelChannelProtocolSchema),
      base_url: z.string().regex(new RegExp("^https?://[^/?#@\\s]+(/[^?#\\s]*)?$")).optional(),
      api: z.boolean().optional(),
    })
    .strict() as z.ZodType<PersonaManifestModelChannelStaticEndpoint>;
export const PersonaManifestModelChannelItemSchema: z.ZodType<PersonaManifestModelChannelItem> = z
  .object({
    id: z.lazy(() => PersonaManifestModelChannelContributionIDSchema),
    name: z.string().min(1).max(80),
    description: z.string().max(300).optional(),
    dynamic: z.boolean().optional(),
    default_channel_name: z.string().regex(new RegExp("^[A-Za-z_][A-Za-z0-9_-]{0,63}$")).optional(),
    protocols: z
      .array(z.lazy(() => PersonaManifestModelChannelProtocolSchema))
      .min(1)
      .max(8)
      .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length),
    supports_direct_api: z.boolean().optional(),
    base_url: z.string().regex(new RegExp("^https?://[^/?#@\\s]+(/[^?#\\s]*)?$")).optional(),
    endpoints: z
      .array(z.lazy(() => PersonaManifestModelChannelStaticEndpointSchema))
      .max(8)
      .optional(),
    models: z
      .array(z.lazy(() => PersonaManifestProviderModelSchema))
      .max(256)
      .optional(),
    credential: z.lazy(() => PersonaManifestModelChannelCredentialSchema).optional(),
    config_keys: z
      .array(z.string().min(1).max(64))
      .max(32)
      .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length)
      .optional(),
    adopt_launchers: z
      .array(z.string().regex(new RegExp("^[A-Za-z_][A-Za-z0-9_-]{0,63}$")))
      .max(16)
      .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length)
      .optional(),
  })
  .strict() as z.ZodType<PersonaManifestModelChannelItem>;
export const PersonaManifestAPIItemSchema: z.ZodType<PersonaManifestAPIItem> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    prefix: z.lazy(() => PersonaManifestIDSchema),
    features: z.array(z.string().regex(new RegExp("^[a-z][a-z0-9_]{0,47}$"))).optional(),
    events: z.array(z.string().regex(new RegExp("^[a-z][a-z0-9_]{0,47}$"))).optional(),
    receipts: z.array(z.lazy(() => PersonaManifestAPIReceiptSchema)).optional(),
  })
  .strict() as z.ZodType<PersonaManifestAPIItem>;
export const PersonaManifestAPIReceiptSchema: z.ZodType<PersonaManifestAPIReceipt> = z
  .object({
    method: z.union([z.literal("POST"), z.literal("PUT"), z.literal("PATCH"), z.literal("DELETE")]),
    path: z.string().regex(new RegExp("^/")),
    kind: z.string().regex(new RegExp("^[a-z][a-z0-9_]{0,47}$")),
  })
  .strict() as z.ZodType<PersonaManifestAPIReceipt>;
export const PersonaManifestAssistantItemSchema: z.ZodType<PersonaManifestAssistantItem> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    title: z.string().max(40).optional(),
    skills: z.array(z.string()).optional(),
    instructions: z.string().optional(),
    gate: z.string().optional(),
  })
  .strict() as z.ZodType<PersonaManifestAssistantItem>;
export const PersonaManifestMCPServerItemSchema: z.ZodType<PersonaManifestMCPServerItem> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    title: z.string().max(40).optional(),
    command: z.string().regex(new RegExp("^[a-z][a-z0-9-]{0,31}$")),
    env: z.string().regex(new RegExp("^PERSONA_[A-Z0-9_]{1,56}$")).optional(),
    args: z.array(z.string()).optional(),
    requires: z.array(z.string().min(1)).optional(),
    allow: z.array(z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,64}$"))).optional(),
    deny: z.array(z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,64}$"))).optional(),
  })
  .strict() as z.ZodType<PersonaManifestMCPServerItem>;
export const PersonaManifestMCPToolNameSchema: z.ZodType<PersonaManifestMCPToolName> = z
  .string()
  .regex(new RegExp("^[a-z][a-z0-9_]{0,63}$")) as z.ZodType<PersonaManifestMCPToolName>;
export const PersonaManifestMCPToolAccessSchema: z.ZodType<PersonaManifestMCPToolAccess> = z.union([
  z.literal("read"),
  z.literal("write"),
]) as z.ZodType<PersonaManifestMCPToolAccess>;
export const PersonaManifestMCPToolSensitivitySchema: z.ZodType<PersonaManifestMCPToolSensitivity> =
  z.union([
    z.literal("normal"),
    z.literal("outward"),
    z.literal("high"),
  ]) as z.ZodType<PersonaManifestMCPToolSensitivity>;
export const PersonaManifestMCPToolInputSchemaSchema: z.ZodType<PersonaManifestMCPToolInputSchema> =
  z.unknown() as z.ZodType<PersonaManifestMCPToolInputSchema>;
export const PersonaManifestMCPToolItemSchema: z.ZodType<PersonaManifestMCPToolItem> = z
  .object({
    id: z.lazy(() => PersonaManifestMCPToolNameSchema),
    description: z.string().min(1).max(2000),
    input_schema: z.lazy(() => PersonaManifestMCPToolInputSchemaSchema),
    access: z.lazy(() => PersonaManifestMCPToolAccessSchema),
    sensitivity: z.lazy(() => PersonaManifestMCPToolSensitivitySchema).optional(),
    agents: z.boolean().optional(),
  })
  .strict() as z.ZodType<PersonaManifestMCPToolItem>;
export const PersonaManifestPromptSectionContributionIDSchema: z.ZodType<PersonaManifestPromptSectionContributionID> =
  z
    .string()
    .regex(
      new RegExp("^[a-z0-9][a-z0-9_-]{0,31}$"),
    ) as z.ZodType<PersonaManifestPromptSectionContributionID>;
export const PersonaManifestPromptSectionItemSchema: z.ZodType<PersonaManifestPromptSectionItem> = z
  .object({
    id: z.lazy(() => PersonaManifestPromptSectionContributionIDSchema),
    files: z
      .object({})
      .catchall(z.string().regex(new RegExp("\\.md$")))
      .refine((v) => Object.keys(v).length >= 1)
      .refine((v) =>
        Object.keys(v).every(
          (k) =>
            z.string().regex(new RegExp("^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$")).safeParse(k).success,
        ),
      ),
    tools: z
      .array(z.lazy(() => PersonaManifestMCPToolNameSchema))
      .min(1)
      .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length)
      .optional(),
  })
  .strict() as z.ZodType<PersonaManifestPromptSectionItem>;
export const PersonaManifestUIItemSchema: z.ZodType<PersonaManifestUIItem> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    title: z.string().min(1).max(40),
    placement: z.lazy(() => PersonaViewPlacementSchema),
    clients: z
      .array(z.lazy(() => PersonaViewPlatformSchema))
      .min(1)
      .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length)
      .optional(),
    fallback_ui: z.lazy(() => PersonaManifestIDSchema).optional(),
    hosts: z.array(z.lazy(() => PersonaManifestHostSchema)).optional(),
    icon: z.lazy(() => PersonaViewNavIconSchema).optional(),
    icon_color: z.lazy(() => PersonaViewColorSchema).optional(),
    opens: z.string().optional(),
    connector: z.string().optional(),
    families: z
      .array(z.lazy(() => PersonaViewWidgetFamilySchema))
      .min(1)
      .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length)
      .optional(),
    refresh_minutes: z.number().int().min(15).max(1440).optional(),
    group: z.lazy(() => PersonaManifestUIGroupSchema).optional(),
    web_bundle: z.lazy(() => PersonaManifestWebBundleSchema).optional(),
  })
  .strict()
  .and(
    z.union([
      z
        .object({ placement: z.literal("widget").optional(), families: z.unknown() })
        .passthrough()
        .refine((v) => ["families"].every((k) => Object.hasOwn(v, k))),
      z
        .object({
          placement: z
            .unknown()
            .refine((v) => !z.literal("widget").safeParse(v).success)
            .optional(),
        })
        .passthrough()
        .refine(
          (v) =>
            !z
              .union([
                z
                  .object({ families: z.unknown() })
                  .passthrough()
                  .refine((v) => ["families"].every((k) => Object.hasOwn(v, k))),
                z
                  .object({ refresh_minutes: z.unknown() })
                  .passthrough()
                  .refine((v) => ["refresh_minutes"].every((k) => Object.hasOwn(v, k))),
              ])
              .safeParse(v).success,
        ),
    ]),
  )
  .refine(
    (v) =>
      !z
        .object({
          placement: z
            .unknown()
            .refine(
              (v) =>
                !z
                  .union([
                    z.literal("nav_page"),
                    z.literal("extension_page"),
                    z.literal("plugin_page"),
                  ])
                  .safeParse(v).success,
            )
            .optional(),
        })
        .passthrough()
        .and(
          z.union([
            z
              .object({ fallback_ui: z.unknown() })
              .passthrough()
              .refine((v) => ["fallback_ui"].every((k) => Object.hasOwn(v, k))),
            z
              .object({ web_bundle: z.unknown() })
              .passthrough()
              .refine((v) => ["web_bundle"].every((k) => Object.hasOwn(v, k))),
          ]),
        )
        .safeParse(v).success,
  ) as z.ZodType<PersonaManifestUIItem>;
export const PersonaManifestWebBundleTierSchema: z.ZodType<PersonaManifestWebBundleTier> = z.union([
  z.literal("static"),
  z.literal("privileged"),
]) as z.ZodType<PersonaManifestWebBundleTier>;
export const PersonaManifestWebBundleSchema: z.ZodType<PersonaManifestWebBundle> = z
  .object({
    tier: z.lazy(() => PersonaManifestWebBundleTierSchema),
    entry: z
      .lazy(() => PersonaManifestWebBundlePathSchema)
      .and(
        z
          .unknown()
          .refine((v) => typeof v !== "string" || new RegExp("\\.[hH][tT][mM][lL]?$").test(v)),
      ),
    files: z
      .array(z.lazy(() => PersonaManifestWebBundleFileSchema))
      .min(1)
      .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length),
    allowed_actions: z
      .array(z.string().max(128).regex(new RegExp("^[A-Za-z0-9][A-Za-z0-9_.:-]*$")))
      .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length)
      .optional(),
    action_metadata: z
      .object({})
      .catchall(z.lazy(() => PersonaManifestWebBundleActionMetadataSchema))
      .optional(),
  })
  .strict()
  .and(
    z.union([
      z
        .object({ tier: z.literal("static").optional() })
        .passthrough()
        .refine(
          (v) =>
            !z
              .union([
                z
                  .object({ allowed_actions: z.unknown() })
                  .passthrough()
                  .refine((v) => ["allowed_actions"].every((k) => Object.hasOwn(v, k))),
                z
                  .object({ action_metadata: z.unknown() })
                  .passthrough()
                  .refine((v) => ["action_metadata"].every((k) => Object.hasOwn(v, k))),
              ])
              .safeParse(v).success,
        ),
      z.object({ tier: z.literal("privileged").optional() }).passthrough(),
    ]),
  ) as z.ZodType<PersonaManifestWebBundle>;
export const PersonaManifestWebBundleActionMetadataSchema: z.ZodType<PersonaManifestWebBundleActionMetadata> =
  z
    .object({ confirm: z.boolean().optional(), destructive: z.boolean().optional() })
    .strict() as z.ZodType<PersonaManifestWebBundleActionMetadata>;
export const PersonaManifestWebBundlePathSchema: z.ZodType<PersonaManifestWebBundlePath> = z
  .string()
  .regex(
    new RegExp("^[A-Za-z0-9_.~-]*[A-Za-z0-9_~-](?:/[A-Za-z0-9_.~-]*[A-Za-z0-9_~-])*$"),
  ) as z.ZodType<PersonaManifestWebBundlePath>;
export const PersonaManifestWebBundleFileSchema: z.ZodType<PersonaManifestWebBundleFile> = z
  .object({
    path: z.lazy(() => PersonaManifestWebBundlePathSchema),
    sha256: z.string().regex(new RegExp("^[0-9a-f]{64}$")),
    bytes: z.number().int().min(0).max(209715200),
  })
  .strict() as z.ZodType<PersonaManifestWebBundleFile>;
export const PersonaManifestUIGroupSchema: z.ZodType<PersonaManifestUIGroup> = z
  .object({
    id: z.string().regex(new RegExp("^[a-z][a-z0-9-]{0,31}$")),
    title: z.string().min(1).max(40),
  })
  .strict() as z.ZodType<PersonaManifestUIGroup>;
export const PersonaManifestAgentSourceItemSchema: z.ZodType<PersonaManifestAgentSourceItem> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    name: z.string().min(1),
    providers: z.array(z.string().regex(new RegExp("^[a-z][a-z0-9_]{0,31}$"))).optional(),
  })
  .strict() as z.ZodType<PersonaManifestAgentSourceItem>;
export const PersonaManifestChannelItemSchema: z.ZodType<PersonaManifestChannelItem> = z
  .object({
    id: z.string().regex(new RegExp("^[a-z][a-z0-9_]{0,31}$")),
    name: z.string().min(1).max(40),
    kind: z.union([z.literal("im"), z.literal("mention")]),
    connector: z.string().optional(),
    bind: z.union([z.literal("qr"), z.literal("code"), z.literal("fields")]).optional(),
    description: z.string().optional(),
    capabilities: z.lazy(() => PersonaManifestChannelCapabilitiesSchema),
  })
  .strict() as z.ZodType<PersonaManifestChannelItem>;
export const PersonaManifestChannelCapabilitiesSchema: z.ZodType<PersonaManifestChannelCapabilities> =
  z
    .object({
      images_in: z.boolean().optional(),
      images_out: z.boolean().optional(),
      files_in: z.boolean().optional(),
      voice_in: z.boolean().optional(),
      format: z.union([z.literal("markdown"), z.literal("plain")]).optional(),
      max_text: z.number().int().min(0).optional(),
      asks: z.union([z.literal("none"), z.literal("text"), z.literal("buttons")]).optional(),
      push: z.boolean().optional(),
      reply_only: z.boolean().optional(),
      typing: z.boolean().optional(),
      progress: z.boolean().optional(),
      threads: z.boolean().optional(),
    })
    .strict() as z.ZodType<PersonaManifestChannelCapabilities>;
export const PersonaManifestEventsItemSchema: z.ZodType<PersonaManifestEventsItem> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    subscribe: z
      .array(
        z.union([
          z.literal("assistant.entries.changed"),
          z.literal("kb.changed"),
          z.literal("kb.forgotten"),
          z.literal("inbox.changed"),
          z.literal("agent.needs_you"),
          z.literal("agent.finished"),
          z.literal("agent.changed"),
          z.literal("todo.changed"),
          z.literal("todo.decision"),
          z.literal("leader.changed"),
          z.literal("leader.report"),
          z.literal("placement.pending"),
          z.literal("lark.messages"),
        ]),
      )
      .min(1),
  })
  .strict() as z.ZodType<PersonaManifestEventsItem>;
export const PersonaManifestShortcutItemSchema: z.ZodType<PersonaManifestShortcutItem> = z
  .object({
    id: z.lazy(() => PersonaManifestIDSchema),
    title: z.string().min(1).max(40),
    description: z.string().max(200).optional(),
    params: z
      .array(z.lazy(() => PersonaManifestShortcutParamSchema))
      .max(8)
      .optional(),
    ui: z.string().optional(),
  })
  .strict() as z.ZodType<PersonaManifestShortcutItem>;
export const PersonaManifestShortcutParamSchema: z.ZodType<PersonaManifestShortcutParam> = z
  .object({
    name: z.string().regex(new RegExp("^[a-z][a-z0-9_]{0,31}$")),
    title: z.string().min(1).max(40),
    kind: z.lazy(() => PersonaManifestShortcutParamKindSchema),
    choices: z
      .array(z.lazy(() => PersonaViewChoiceSchema))
      .min(1)
      .max(50)
      .optional(),
    required: z.boolean().optional(),
  })
  .strict()
  .and(
    z.union([
      z
        .object({ kind: z.literal("choice").optional(), choices: z.unknown() })
        .passthrough()
        .refine((v) => ["choices"].every((k) => Object.hasOwn(v, k))),
      z
        .object({
          kind: z
            .unknown()
            .refine((v) => !z.literal("choice").safeParse(v).success)
            .optional(),
        })
        .passthrough()
        .refine(
          (v) =>
            !z
              .object({ choices: z.unknown() })
              .passthrough()
              .refine((v) => ["choices"].every((k) => Object.hasOwn(v, k)))
              .safeParse(v).success,
        ),
    ]),
  ) as z.ZodType<PersonaManifestShortcutParam>;
export const PersonaManifestShortcutParamKindSchema: z.ZodType<PersonaManifestShortcutParamKind> =
  z.union([
    z.literal("text"),
    z.literal("number"),
    z.literal("toggle"),
    z.literal("choice"),
  ]) as z.ZodType<PersonaManifestShortcutParamKind>;
export const PersonaMessagingMessagingCapabilitySchema: z.ZodType<PersonaMessagingMessagingCapability> =
  z.union([
    z.literal("send"),
    z.literal("read"),
    z.literal("read_only"),
    z.literal("accounts"),
    z.literal("pinned"),
    z.literal("mentions"),
    z.literal("attachments"),
    z.literal("attachment_replies"),
    z.literal("threads"),
    z.literal("topics"),
    z.literal("reactions"),
    z.literal("read_receipts"),
    z.literal("chat_pins"),
    z.literal("profiles"),
    z.literal("url_previews"),
    z.literal("documents"),
    z.literal("doc_comments"),
    z.literal("posts"),
    z.literal("edit_history"),
    z.literal("translation"),
  ]) as z.ZodType<PersonaMessagingMessagingCapability>;
export const PersonaMessagingMessagingComposerModeSchema: z.ZodType<PersonaMessagingMessagingComposerMode> =
  z
    .object({
      id: z.string().regex(new RegExp("^[a-z][a-z0-9_]{0,31}$")),
      title: z.string().min(1).max(20),
      icon: z.string().optional(),
      description: z.string().max(200).optional(),
      attachments: z.boolean(),
      mentions: z.boolean(),
      prepare: z.boolean().optional(),
      threads: z.boolean().optional(),
    })
    .strict() as z.ZodType<PersonaMessagingMessagingComposerMode>;
export const PersonaMessagingMessagingLinkSchema: z.ZodType<PersonaMessagingMessagingLink> = z
  .object({
    hosts: z
      .array(z.string().regex(new RegExp("^(\\*\\.)?[a-z0-9.-]+$")))
      .min(1)
      .max(16),
    paths: z
      .array(z.string().regex(new RegExp("^/")))
      .max(16)
      .optional(),
    opens: z.string().regex(new RegExp("^(document|post|ui:[a-z][a-z0-9_-]{0,31})$")),
  })
  .strict() as z.ZodType<PersonaMessagingMessagingLink>;
export const PersonaMessagingMessagingItemSchema: z.ZodType<PersonaMessagingMessagingItem> = z
  .object({
    id: z.string().regex(new RegExp("^[a-z][a-z0-9_]{0,31}$")),
    name: z.string().min(1).max(12),
    icon: z.string().optional(),
    capabilities: z
      .array(z.string().regex(new RegExp("^[a-z][a-z0-9_]{0,31}$")))
      .max(32)
      .optional(),
    composer_modes: z
      .array(z.lazy(() => PersonaMessagingMessagingComposerModeSchema))
      .max(6)
      .optional(),
    settings_ui: z.string().regex(new RegExp("^[a-z][a-z0-9_-]{0,31}$")).optional(),
    links: z
      .array(z.lazy(() => PersonaMessagingMessagingLinkSchema))
      .max(8)
      .optional(),
  })
  .strict() as z.ZodType<PersonaMessagingMessagingItem>;
export const PersonaMessagingMessagingSourceSchema: z.ZodType<PersonaMessagingMessagingSource> = z
  .object({
    extension: z.string(),
    id: z.string(),
    name: z.string(),
    icon: z.string().optional(),
    capabilities: z.array(z.string()).optional(),
    composer_modes: z.array(z.lazy(() => PersonaMessagingMessagingComposerModeSchema)).optional(),
    settings_ui: z.string().optional(),
    links: z.array(z.lazy(() => PersonaMessagingMessagingLinkSchema)).optional(),
  })
  .passthrough() as z.ZodType<PersonaMessagingMessagingSource>;
export const PersonaMessagingMessagingSourcesSchema: z.ZodType<PersonaMessagingMessagingSources> = z
  .object({ sources: z.array(z.lazy(() => PersonaMessagingMessagingSourceSchema)) })
  .passthrough() as z.ZodType<PersonaMessagingMessagingSources>;
export const PersonaMessagingMessagingStatusSchema: z.ZodType<PersonaMessagingMessagingStatus> = z
  .object({
    configured: z.boolean(),
    connected: z.boolean(),
    signed_in: z.boolean(),
    name: z.string().max(200).optional(),
    error: z.string().max(2000).optional(),
    modes: z.array(z.string()).max(6).optional(),
  })
  .passthrough() as z.ZodType<PersonaMessagingMessagingStatus>;
export const PersonaMessagingMessagingMeSchema: z.ZodType<PersonaMessagingMessagingMe> = z
  .object({
    account: z.string().max(200),
    user_id: z.string().min(1).max(200),
    name: z.string().max(200).optional(),
  })
  .passthrough() as z.ZodType<PersonaMessagingMessagingMe>;
export const PersonaMessagingMessagingAccountSchema: z.ZodType<PersonaMessagingMessagingAccount> = z
  .object({
    id: z.string().min(1).max(200),
    name: z.string().max(200).optional(),
    avatar: z.string().max(2000).optional(),
    avatar_url: z.string().max(8192).optional(),
    tenant: z.string().max(200).optional(),
    signed_in: z.boolean(),
    unread: z.number().int().min(0).optional(),
  })
  .passthrough() as z.ZodType<PersonaMessagingMessagingAccount>;
export const PersonaMessagingMessagingAccountsSchema: z.ZodType<PersonaMessagingMessagingAccounts> =
  z
    .object({
      accounts: z.array(z.lazy(() => PersonaMessagingMessagingAccountSchema)).max(32),
      default: z.string().optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingAccounts>;
export const PersonaMessagingMessagingConversationKindSchema: z.ZodType<PersonaMessagingMessagingConversationKind> =
  z.union([
    z.literal("direct"),
    z.literal("group"),
    z.literal("topic_group"),
    z.literal("bot"),
  ]) as z.ZodType<PersonaMessagingMessagingConversationKind>;
export const PersonaMessagingMessagingConversationSchema: z.ZodType<PersonaMessagingMessagingConversation> =
  z
    .object({
      id: z.string().min(1).max(200),
      name: z.string().max(500),
      avatar: z.string().max(2000).optional(),
      avatar_url: z.string().max(8192).optional(),
      kind: z.lazy(() => PersonaMessagingMessagingConversationKindSchema),
      unread: z.number().int().min(0),
      marked_unread: z.boolean().optional(),
      mentioned: z.boolean().optional(),
      muted: z.boolean().optional(),
      pinned: z.boolean().optional(),
      preview: z.string().max(2000),
      preview_sender: z.string().max(200).optional(),
      preview_mine: z.boolean().optional(),
      updated_at: z.string().optional(),
      read_position: z.lazy(() => PersonaMessagingMessagingPositionSchema).optional(),
      mention_position: z.lazy(() => PersonaMessagingMessagingPositionSchema).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingConversation>;
export const PersonaMessagingMessagingPositionSchema: z.ZodType<PersonaMessagingMessagingPosition> =
  z.string().regex(new RegExp("^[0-9]{1,40}$")) as z.ZodType<PersonaMessagingMessagingPosition>;
export const PersonaMessagingMessagingConversationPageSchema: z.ZodType<PersonaMessagingMessagingConversationPage> =
  z
    .object({
      account: z.string().optional(),
      conversations: z.array(z.lazy(() => PersonaMessagingMessagingConversationSchema)).max(200),
      next_cursor: z.string().max(2000).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingConversationPage>;
export const PersonaMessagingMessagingPersonSchema: z.ZodType<PersonaMessagingMessagingPerson> = z
  .object({
    id: z.string().max(200).optional(),
    name: z.string().max(200),
    avatar: z.string().max(2000).optional(),
    avatar_url: z.string().max(8192).optional(),
    kind: z.union([z.literal("user"), z.literal("bot"), z.literal("system")]).optional(),
  })
  .passthrough() as z.ZodType<PersonaMessagingMessagingPerson>;
export const PersonaMessagingMessagingMembersSchema: z.ZodType<PersonaMessagingMessagingMembers> = z
  .object({ members: z.array(z.lazy(() => PersonaMessagingMessagingPersonSchema)).max(200) })
  .passthrough() as z.ZodType<PersonaMessagingMessagingMembers>;
export const PersonaMessagingMessagingReplyToSchema: z.ZodType<PersonaMessagingMessagingReplyTo> = z
  .object({
    id: z.string().max(200),
    sender_name: z.string().max(200).optional(),
    summary: z.string().max(2000),
    recalled: z.boolean().optional(),
  })
  .passthrough() as z.ZodType<PersonaMessagingMessagingReplyTo>;
export const PersonaMessagingMessagingThreadSchema: z.ZodType<PersonaMessagingMessagingThread> = z
  .object({ count: z.number().int().min(0), latest_at: z.string().optional() })
  .passthrough() as z.ZodType<PersonaMessagingMessagingThread>;
export const PersonaMessagingMessagingReactionSchema: z.ZodType<PersonaMessagingMessagingReaction> =
  z
    .object({
      key: z.string().min(1).max(100),
      count: z.number().int().min(0),
      mine: z.boolean().optional(),
      users: z.array(z.string().max(200)).max(20).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingReaction>;
export const PersonaMessagingMessagingDecorationSchema: z.ZodType<PersonaMessagingMessagingDecoration> =
  z
    .object({
      text: z.string().min(1).max(60),
      icon: z.string().optional(),
      tone: z.lazy(() => PersonaViewToneSchema).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingDecoration>;
export const PersonaMessagingMessagingActionSchema: z.ZodType<PersonaMessagingMessagingAction> = z
  .object({
    id: z.string().regex(new RegExp("^[a-z][a-z0-9_-]{0,63}$")),
    title: z.string().min(1).max(20),
    icon: z.string().optional(),
    destructive: z.boolean().optional(),
    confirm: z.string().max(200).optional(),
  })
  .passthrough() as z.ZodType<PersonaMessagingMessagingAction>;
export const PersonaMessagingMessagingEditVersionSchema: z.ZodType<PersonaMessagingMessagingEditVersion> =
  z
    .object({
      edited_at: z.string().optional(),
      text: z.string().max(20000),
      parts: z
        .array(z.lazy(() => PersonaMessagingMessagingPartSchema))
        .max(500)
        .optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingEditVersion>;
export const PersonaMessagingMessagingMessageSchema: z.ZodType<PersonaMessagingMessagingMessage> = z
  .object({
    id: z.string().min(1).max(200),
    position: z.lazy(() => PersonaMessagingMessagingPositionSchema),
    created_at: z.string().optional(),
    sender: z.lazy(() => PersonaMessagingMessagingPersonSchema),
    mine: z.boolean(),
    client_id: z.string().max(100).optional(),
    state: z.union([z.literal("pending"), z.literal("failed")]).optional(),
    parts: z.array(z.lazy(() => PersonaMessagingMessagingPartSchema)).max(500),
    text: z.string().max(20000),
    reply_to: z.lazy(() => PersonaMessagingMessagingReplyToSchema).optional(),
    thread: z.lazy(() => PersonaMessagingMessagingThreadSchema).optional(),
    reactions: z
      .array(z.lazy(() => PersonaMessagingMessagingReactionSchema))
      .max(100)
      .optional(),
    edited: z.boolean().optional(),
    edit_history: z
      .array(z.lazy(() => PersonaMessagingMessagingEditVersionSchema))
      .max(50)
      .optional(),
    recalled: z.boolean().optional(),
    decorations: z
      .array(z.lazy(() => PersonaMessagingMessagingDecorationSchema))
      .max(3)
      .optional(),
    private: z.boolean().optional(),
    private_text: z.string().max(2000).optional(),
    actions: z
      .array(z.lazy(() => PersonaMessagingMessagingActionSchema))
      .max(8)
      .optional(),
    can_pin: z.boolean().optional(),
    can_unpin: z.boolean().optional(),
    can_reply: z.boolean().optional(),
    can_react: z.boolean().optional(),
    read: z.boolean().optional(),
  })
  .passthrough() as z.ZodType<PersonaMessagingMessagingMessage>;
export const PersonaMessagingMessagingMessagePageSchema: z.ZodType<PersonaMessagingMessagingMessagePage> =
  z
    .object({
      account: z.string().optional(),
      messages: z.array(z.lazy(() => PersonaMessagingMessagingMessageSchema)).max(200),
      has_older: z.boolean(),
      has_newer: z.boolean().optional(),
      older_cursor: z.string().max(2000).optional(),
      newer_cursor: z.string().max(2000).optional(),
      root: z.lazy(() => PersonaMessagingMessagingMessageSchema).optional(),
      topic: z.boolean().optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingMessagePage>;
export const PersonaMessagingMessagingMessageAnswerSchema: z.ZodType<PersonaMessagingMessagingMessageAnswer> =
  z
    .object({
      account: z.string().optional(),
      message: z.lazy(() => PersonaMessagingMessagingMessageSchema),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingMessageAnswer>;
export const PersonaMessagingMessagingMarksSchema: z.ZodType<PersonaMessagingMessagingMarks> =
  z.union([
    z.literal("bold"),
    z.literal("italic"),
    z.literal("underline"),
    z.literal("strike"),
    z.literal("code"),
  ]) as z.ZodType<PersonaMessagingMessagingMarks>;
export const PersonaMessagingMessagingBlockSchema: z.ZodType<PersonaMessagingMessagingBlock> =
  z.union([
    z.literal("paragraph"),
    z.literal("heading1"),
    z.literal("heading2"),
    z.literal("heading3"),
    z.literal("quote"),
    z.literal("code"),
    z.literal("list_item"),
  ]) as z.ZodType<PersonaMessagingMessagingBlock>;
export const PersonaMessagingMessagingListSchema: z.ZodType<PersonaMessagingMessagingList> = z
  .object({
    ordered: z.boolean(),
    level: z.number().int().min(0).max(8).optional(),
    start: z.number().int().min(0).optional(),
  })
  .passthrough() as z.ZodType<PersonaMessagingMessagingList>;
export const PersonaMessagingMessagingMediaSizeSchema: z.ZodType<PersonaMessagingMessagingMediaSize> =
  z
    .object({
      media: z.string().min(1).max(2000),
      width: z.number().int().min(0).optional(),
      height: z.number().int().min(0).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingMediaSize>;
export const PersonaMessagingMessagingFieldSchema: z.ZodType<PersonaMessagingMessagingField> = z
  .object({ label: z.string().max(100), value: z.string().max(2000) })
  .passthrough() as z.ZodType<PersonaMessagingMessagingField>;
export const PersonaMessagingMessagingPreviewSchema: z.ZodType<PersonaMessagingMessagingPreview> = z
  .object({ sender_name: z.string().max(200).optional(), text: z.string().max(2000) })
  .passthrough() as z.ZodType<PersonaMessagingMessagingPreview>;
export const PersonaMessagingMessagingPartSchema: z.ZodType<PersonaMessagingMessagingPart> = z
  .union([
    z.lazy(() => PersonaMessagingMessagingTextPartSchema),
    z.lazy(() => PersonaMessagingMessagingMentionPartSchema),
    z.lazy(() => PersonaMessagingMessagingLinkPartSchema),
    z.lazy(() => PersonaMessagingMessagingEmojiPartSchema),
    z.lazy(() => PersonaMessagingMessagingStickerPartSchema),
    z.lazy(() => PersonaMessagingMessagingImagePartSchema),
    z.lazy(() => PersonaMessagingMessagingFilePartSchema),
    z.lazy(() => PersonaMessagingMessagingVideoPartSchema),
    z.lazy(() => PersonaMessagingMessagingAudioPartSchema),
    z.lazy(() => PersonaMessagingMessagingCodePartSchema),
    z.lazy(() => PersonaMessagingMessagingDividerPartSchema),
    z.lazy(() => PersonaMessagingMessagingCardPartSchema),
    z.lazy(() => PersonaMessagingMessagingForwardPartSchema),
    z.lazy(() => PersonaMessagingMessagingSharePartSchema),
    z.lazy(() => PersonaMessagingMessagingSystemPartSchema),
  ])
  .refine(
    (v) =>
      [
        z.lazy(() => PersonaMessagingMessagingTextPartSchema),
        z.lazy(() => PersonaMessagingMessagingMentionPartSchema),
        z.lazy(() => PersonaMessagingMessagingLinkPartSchema),
        z.lazy(() => PersonaMessagingMessagingEmojiPartSchema),
        z.lazy(() => PersonaMessagingMessagingStickerPartSchema),
        z.lazy(() => PersonaMessagingMessagingImagePartSchema),
        z.lazy(() => PersonaMessagingMessagingFilePartSchema),
        z.lazy(() => PersonaMessagingMessagingVideoPartSchema),
        z.lazy(() => PersonaMessagingMessagingAudioPartSchema),
        z.lazy(() => PersonaMessagingMessagingCodePartSchema),
        z.lazy(() => PersonaMessagingMessagingDividerPartSchema),
        z.lazy(() => PersonaMessagingMessagingCardPartSchema),
        z.lazy(() => PersonaMessagingMessagingForwardPartSchema),
        z.lazy(() => PersonaMessagingMessagingSharePartSchema),
        z.lazy(() => PersonaMessagingMessagingSystemPartSchema),
      ].filter((s) => s.safeParse(v).success).length === 1,
  ) as z.ZodType<PersonaMessagingMessagingPart>;
export const PersonaMessagingMessagingTextPartSchema: z.ZodType<PersonaMessagingMessagingTextPart> =
  z
    .object({
      kind: z.literal("text"),
      text: z.string().max(20000),
      marks: z
        .array(z.lazy(() => PersonaMessagingMessagingMarksSchema))
        .max(5)
        .optional(),
      url: z.string().max(2000).optional(),
      block: z.lazy(() => PersonaMessagingMessagingBlockSchema).optional(),
      list: z.lazy(() => PersonaMessagingMessagingListSchema).optional(),
      block_id: z.string().max(200).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingTextPart>;
export const PersonaMessagingMessagingMentionPartSchema: z.ZodType<PersonaMessagingMessagingMentionPart> =
  z
    .object({
      kind: z.literal("mention"),
      text: z.string().max(200),
      user_id: z.string().max(200).optional(),
      all: z.boolean().optional(),
      block: z.lazy(() => PersonaMessagingMessagingBlockSchema).optional(),
      list: z.lazy(() => PersonaMessagingMessagingListSchema).optional(),
      block_id: z.string().max(200).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingMentionPart>;
export const PersonaMessagingMessagingLinkPartSchema: z.ZodType<PersonaMessagingMessagingLinkPart> =
  z
    .object({
      kind: z.literal("link"),
      text: z.string().max(2000),
      url: z.string().min(1).max(2000),
      block: z.lazy(() => PersonaMessagingMessagingBlockSchema).optional(),
      list: z.lazy(() => PersonaMessagingMessagingListSchema).optional(),
      block_id: z.string().max(200).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingLinkPart>;
export const PersonaMessagingMessagingEmojiPartSchema: z.ZodType<PersonaMessagingMessagingEmojiPart> =
  z
    .object({
      kind: z.literal("emoji"),
      key: z.string().min(1).max(100),
      text: z.string().max(100),
      block: z.lazy(() => PersonaMessagingMessagingBlockSchema).optional(),
      list: z.lazy(() => PersonaMessagingMessagingListSchema).optional(),
      block_id: z.string().max(200).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingEmojiPart>;
export const PersonaMessagingMessagingStickerPartSchema: z.ZodType<PersonaMessagingMessagingStickerPart> =
  z
    .object({
      kind: z.literal("sticker"),
      media: z.string().min(1).max(2000),
      width: z.number().int().min(0).optional(),
      height: z.number().int().min(0).optional(),
      text: z.string().max(100).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingStickerPart>;
export const PersonaMessagingMessagingImagePartSchema: z.ZodType<PersonaMessagingMessagingImagePart> =
  z
    .object({
      kind: z.literal("image"),
      media: z.string().min(1).max(2000),
      width: z.number().int().min(0).optional(),
      height: z.number().int().min(0).optional(),
      text: z.string().max(100).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingImagePart>;
export const PersonaMessagingMessagingFilePartSchema: z.ZodType<PersonaMessagingMessagingFilePart> =
  z
    .object({
      kind: z.literal("file"),
      name: z.string().min(1).max(500),
      media: z.string().max(2000).optional(),
      size: z.number().int().min(0).optional(),
      ext: z.string().max(20).optional(),
      expired: z.boolean().optional(),
      text: z.string().max(500).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingFilePart>;
export const PersonaMessagingMessagingVideoPartSchema: z.ZodType<PersonaMessagingMessagingVideoPart> =
  z
    .object({
      kind: z.literal("video"),
      media: z.string().min(1).max(2000),
      duration_ms: z.number().int().min(0).optional(),
      poster: z.lazy(() => PersonaMessagingMessagingMediaSizeSchema).optional(),
      text: z.string().max(100).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingVideoPart>;
export const PersonaMessagingMessagingAudioPartSchema: z.ZodType<PersonaMessagingMessagingAudioPart> =
  z
    .object({
      kind: z.literal("audio"),
      media: z.string().min(1).max(2000),
      duration_ms: z.number().int().min(0).optional(),
      text: z.string().max(100).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingAudioPart>;
export const PersonaMessagingMessagingCodePartSchema: z.ZodType<PersonaMessagingMessagingCodePart> =
  z
    .object({
      kind: z.literal("code"),
      text: z.string().max(20000),
      language: z.string().max(40).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingCodePart>;
export const PersonaMessagingMessagingDividerPartSchema: z.ZodType<PersonaMessagingMessagingDividerPart> =
  z
    .object({ kind: z.literal("divider"), text: z.string().max(100).optional() })
    .passthrough() as z.ZodType<PersonaMessagingMessagingDividerPart>;
export const PersonaMessagingMessagingCardPartSchema: z.ZodType<PersonaMessagingMessagingCardPart> =
  z
    .object({
      kind: z.literal("card"),
      view: z.lazy(() => PersonaViewViewSchema),
      text: z.string().max(2000).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingCardPart>;
export const PersonaMessagingMessagingForwardPartSchema: z.ZodType<PersonaMessagingMessagingForwardPart> =
  z
    .object({
      kind: z.literal("forward"),
      title: z.string().max(500),
      messages: z
        .array(z.lazy(() => PersonaMessagingMessagingMessageSchema))
        .max(50)
        .optional(),
      previews: z
        .array(z.lazy(() => PersonaMessagingMessagingPreviewSchema))
        .max(10)
        .optional(),
      count: z.number().int().min(0).optional(),
      text: z.string().max(500).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingForwardPart>;
export const PersonaMessagingMessagingSharePartSchema: z.ZodType<PersonaMessagingMessagingSharePart> =
  z
    .object({
      kind: z.literal("share"),
      title: z.string().max(500),
      subtitle: z.string().max(500).optional(),
      image: z.lazy(() => PersonaMessagingMessagingMediaSizeSchema).optional(),
      fields: z
        .array(z.lazy(() => PersonaMessagingMessagingFieldSchema))
        .max(12)
        .optional(),
      url: z.string().max(2000).optional(),
      text: z.string().max(500).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingSharePart>;
export const PersonaMessagingMessagingSystemPartSchema: z.ZodType<PersonaMessagingMessagingSystemPart> =
  z
    .object({ kind: z.literal("system"), text: z.string().max(2000) })
    .passthrough() as z.ZodType<PersonaMessagingMessagingSystemPart>;
export const PersonaMessagingMessagingMentionSchema: z.ZodType<PersonaMessagingMessagingMention> = z
  .object({ user_id: z.string().min(1).max(200), name: z.string().max(200) })
  .passthrough() as z.ZodType<PersonaMessagingMessagingMention>;
export const PersonaMessagingMessagingOutgoingSchema: z.ZodType<PersonaMessagingMessagingOutgoing> =
  z
    .object({
      client_id: z.string().regex(new RegExp("^[0-9a-f-]{8,64}$")),
      text: z.string().max(20000),
      mentions: z
        .array(z.lazy(() => PersonaMessagingMessagingMentionSchema))
        .max(50)
        .optional(),
      reply_to: z.string().max(200).optional(),
      thread: z.boolean().optional(),
      mode: z.string().max(32).optional(),
      prepared: z.string().max(2000).optional(),
      expect_user: z.string().max(200).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingOutgoing>;
export const PersonaMessagingMessagingSendReceiptSchema: z.ZodType<PersonaMessagingMessagingSendReceipt> =
  z
    .object({ message_id: z.string().max(200).optional() })
    .passthrough() as z.ZodType<PersonaMessagingMessagingSendReceipt>;
export const PersonaMessagingMessagingComposeSchema: z.ZodType<PersonaMessagingMessagingCompose> = z
  .object({
    mode: z.string().min(1).max(32),
    text: z.string().max(20000),
    reply_to: z.string().max(200).optional(),
    values: z.object({}).catchall(z.string().max(2000)).optional(),
  })
  .passthrough() as z.ZodType<PersonaMessagingMessagingCompose>;
export const PersonaMessagingMessagingComposeAnswerSchema: z.ZodType<PersonaMessagingMessagingComposeAnswer> =
  z
    .object({
      ready: z.boolean().optional(),
      token: z.string().max(2000).optional(),
      view: z.lazy(() => PersonaViewViewSchema).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingComposeAnswer>;
export const PersonaMessagingMessagingReadReportSchema: z.ZodType<PersonaMessagingMessagingReadReport> =
  z
    .object({
      position: z.lazy(() => PersonaMessagingMessagingPositionSchema),
      message_ids: z.array(z.string().max(200)).max(100).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingReadReport>;
export const PersonaMessagingMessagingReadStateSchema: z.ZodType<PersonaMessagingMessagingReadState> =
  z
    .object({
      message_id: z.string().max(200),
      read: z.number().int().min(0),
      unread: z.number().int().min(0),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingReadState>;
export const PersonaMessagingMessagingReadStatesSchema: z.ZodType<PersonaMessagingMessagingReadStates> =
  z
    .object({ states: z.array(z.lazy(() => PersonaMessagingMessagingReadStateSchema)).max(100) })
    .passthrough() as z.ZodType<PersonaMessagingMessagingReadStates>;
export const PersonaMessagingMessagingChatPinSchema: z.ZodType<PersonaMessagingMessagingChatPin> = z
  .object({
    id: z.string().max(200),
    message_id: z.string().max(200),
    message: z.lazy(() => PersonaMessagingMessagingMessageSchema).optional(),
    operator_name: z.string().max(200).optional(),
    created_at: z.string().optional(),
  })
  .passthrough() as z.ZodType<PersonaMessagingMessagingChatPin>;
export const PersonaMessagingMessagingChatPinsSchema: z.ZodType<PersonaMessagingMessagingChatPins> =
  z
    .object({
      account: z.string().optional(),
      items: z.array(z.lazy(() => PersonaMessagingMessagingChatPinSchema)).max(100),
      next_cursor: z.string().max(2000).optional(),
      total: z.number().int().min(0).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingChatPins>;
export const PersonaMessagingMessagingPinTargetSchema: z.ZodType<PersonaMessagingMessagingPinTarget> =
  z
    .object({
      message: z.lazy(() => PersonaMessagingMessagingMessageSchema),
      root: z.lazy(() => PersonaMessagingMessagingMessageSchema).optional(),
      page: z.lazy(() => PersonaMessagingMessagingMessagePageSchema),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingPinTarget>;
export const PersonaMessagingMessagingPinTargetAnswerSchema: z.ZodType<PersonaMessagingMessagingPinTargetAnswer> =
  z
    .object({
      account: z.string().optional(),
      target: z.lazy(() => PersonaMessagingMessagingPinTargetSchema),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingPinTargetAnswer>;
export const PersonaMessagingMessagingPinAnswerSchema: z.ZodType<PersonaMessagingMessagingPinAnswer> =
  z
    .object({ account: z.string().optional(), pinned: z.boolean() })
    .passthrough() as z.ZodType<PersonaMessagingMessagingPinAnswer>;
export const PersonaMessagingMessagingEmojiSchema: z.ZodType<PersonaMessagingMessagingEmoji> = z
  .object({ label: z.string().max(100), url: z.string().max(2000).optional() })
  .passthrough() as z.ZodType<PersonaMessagingMessagingEmoji>;
export const PersonaMessagingMessagingEmojiGroupSchema: z.ZodType<PersonaMessagingMessagingEmojiGroup> =
  z
    .object({ title: z.string().max(100), keys: z.array(z.string()).max(1000) })
    .passthrough() as z.ZodType<PersonaMessagingMessagingEmojiGroup>;
export const PersonaMessagingMessagingEmojisSchema: z.ZodType<PersonaMessagingMessagingEmojis> = z
  .object({
    emojis: z.object({}).catchall(z.lazy(() => PersonaMessagingMessagingEmojiSchema)),
    groups: z
      .array(z.lazy(() => PersonaMessagingMessagingEmojiGroupSchema))
      .max(50)
      .optional(),
  })
  .passthrough() as z.ZodType<PersonaMessagingMessagingEmojis>;
export const PersonaMessagingMessagingQuickReactionsSchema: z.ZodType<PersonaMessagingMessagingQuickReactions> =
  z
    .object({ keys: z.array(z.string().max(100)).max(20) })
    .passthrough() as z.ZodType<PersonaMessagingMessagingQuickReactions>;
export const PersonaMessagingMessagingURLPreviewSchema: z.ZodType<PersonaMessagingMessagingURLPreview> =
  z
    .object({
      url: z.string().max(2000),
      title: z.string().max(500).optional(),
      host: z.string().max(200).optional(),
      summary: z.string().max(2000).optional(),
      image: z.lazy(() => PersonaMessagingMessagingMediaSizeSchema).optional(),
      author: z.lazy(() => PersonaMessagingMessagingPersonSchema).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingURLPreview>;
export const PersonaMessagingMessagingProfileFieldSchema: z.ZodType<PersonaMessagingMessagingProfileField> =
  z
    .object({
      label: z.string().max(100),
      value: z.string().max(2000),
      url: z.string().max(2000).optional(),
      person: z.string().max(200).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingProfileField>;
export const PersonaMessagingMessagingProfileSchema: z.ZodType<PersonaMessagingMessagingProfile> = z
  .object({
    id: z.string().max(200),
    name: z.string().max(200),
    avatar: z.string().max(2000).optional(),
    avatar_url: z.string().max(8192).optional(),
    cover: z.string().max(2000).optional(),
    kind: z.union([z.literal("user"), z.literal("bot")]).optional(),
    subtitle: z.string().max(500).optional(),
    status: z.string().max(200).optional(),
    description: z.string().max(2000).optional(),
    fields: z
      .array(z.lazy(() => PersonaMessagingMessagingProfileFieldSchema))
      .max(30)
      .optional(),
    can_chat: z.boolean().optional(),
  })
  .passthrough() as z.ZodType<PersonaMessagingMessagingProfile>;
export const PersonaMessagingMessagingChatOpenedSchema: z.ZodType<PersonaMessagingMessagingChatOpened> =
  z
    .object({ conversation_id: z.string().min(1).max(200) })
    .passthrough() as z.ZodType<PersonaMessagingMessagingChatOpened>;
export const PersonaMessagingMessagingDocBlockKindSchema: z.ZodType<PersonaMessagingMessagingDocBlockKind> =
  z.union([
    z.literal("heading"),
    z.literal("paragraph"),
    z.literal("list"),
    z.literal("quote"),
    z.literal("code"),
    z.literal("callout"),
    z.literal("table"),
    z.literal("image"),
    z.literal("divider"),
    z.literal("embed"),
  ]) as z.ZodType<PersonaMessagingMessagingDocBlockKind>;
export const PersonaMessagingMessagingDocBlockSchema: z.ZodType<PersonaMessagingMessagingDocBlock> =
  z
    .object({
      id: z.string().max(200).optional(),
      kind: z.lazy(() => PersonaMessagingMessagingDocBlockKindSchema),
      level: z.number().int().min(1).max(6).optional(),
      ordered: z.boolean().optional(),
      language: z.string().max(40).optional(),
      parts: z
        .array(z.lazy(() => PersonaMessagingMessagingPartSchema))
        .max(2000)
        .optional(),
      items: z
        .array(z.lazy(() => PersonaMessagingMessagingDocBlockSchema))
        .max(2000)
        .optional(),
      rows: z
        .array(z.array(z.lazy(() => PersonaMessagingMessagingDocBlockSchema)))
        .max(500)
        .optional(),
      image: z.lazy(() => PersonaMessagingMessagingMediaSizeSchema).optional(),
      title: z.string().max(500).optional(),
      url: z.string().max(2000).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingDocBlock>;
export const PersonaMessagingMessagingDocPermissionSchema: z.ZodType<PersonaMessagingMessagingDocPermission> =
  z
    .object({ copy: z.boolean().optional(), export: z.boolean().optional() })
    .passthrough() as z.ZodType<PersonaMessagingMessagingDocPermission>;
export const PersonaMessagingMessagingDocumentSchema: z.ZodType<PersonaMessagingMessagingDocument> =
  z
    .object({
      title: z.string().max(2000),
      url: z.string().max(2000),
      blocks: z.array(z.lazy(() => PersonaMessagingMessagingDocBlockSchema)).max(20000),
      permission: z.lazy(() => PersonaMessagingMessagingDocPermissionSchema).optional(),
      partial: z.boolean().optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingDocument>;
export const PersonaMessagingMessagingCommentReplySchema: z.ZodType<PersonaMessagingMessagingCommentReply> =
  z
    .object({
      id: z.string().max(200),
      author: z.lazy(() => PersonaMessagingMessagingPersonSchema),
      parts: z.array(z.lazy(() => PersonaMessagingMessagingPartSchema)).max(500),
      created_at: z.string().optional(),
      edited: z.boolean().optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingCommentReply>;
export const PersonaMessagingMessagingCommentThreadSchema: z.ZodType<PersonaMessagingMessagingCommentThread> =
  z
    .object({
      id: z.string().max(200),
      quote: z.string().max(2000).optional(),
      block_id: z.string().max(200).optional(),
      resolved: z.boolean(),
      replies: z.array(z.lazy(() => PersonaMessagingMessagingCommentReplySchema)).max(500),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingCommentThread>;
export const PersonaMessagingMessagingCommentThreadsSchema: z.ZodType<PersonaMessagingMessagingCommentThreads> =
  z
    .object({
      threads: z.array(z.lazy(() => PersonaMessagingMessagingCommentThreadSchema)).max(1000),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingCommentThreads>;
export const PersonaMessagingMessagingCommentWriteSchema: z.ZodType<PersonaMessagingMessagingCommentWrite> =
  z
    .object({
      url: z.string().min(1).max(2000),
      parts: z
        .array(z.lazy(() => PersonaMessagingMessagingPartSchema))
        .min(1)
        .max(500),
      mentions: z
        .array(z.lazy(() => PersonaMessagingMessagingMentionSchema))
        .max(50)
        .optional(),
      quote: z.string().max(2000).optional(),
      block_id: z.string().max(200).optional(),
      client_id: z.string().regex(new RegExp("^[0-9a-f-]{8,64}$")),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingCommentWrite>;
export const PersonaMessagingMessagingResolveSchema: z.ZodType<PersonaMessagingMessagingResolve> = z
  .object({ url: z.string().min(1).max(2000), resolved: z.boolean() })
  .passthrough() as z.ZodType<PersonaMessagingMessagingResolve>;
export const PersonaMessagingMessagingPostImageSchema: z.ZodType<PersonaMessagingMessagingPostImage> =
  z
    .object({
      media: z.string().min(1).max(2000),
      width: z.number().int().min(0).optional(),
      height: z.number().int().min(0).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingPostImage>;
export const PersonaMessagingMessagingPostSchema: z.ZodType<PersonaMessagingMessagingPost> = z
  .object({
    id: z.string().max(200),
    author: z.lazy(() => PersonaMessagingMessagingPersonSchema),
    parts: z.array(z.lazy(() => PersonaMessagingMessagingPartSchema)).max(2000),
    images: z
      .array(z.lazy(() => PersonaMessagingMessagingPostImageSchema))
      .max(30)
      .optional(),
    reactions: z
      .array(z.lazy(() => PersonaMessagingMessagingReactionSchema))
      .max(100)
      .optional(),
    comment_count: z.number().int().min(0).optional(),
    created_at: z.string().optional(),
    categories: z.array(z.string().max(100)).max(10).optional(),
  })
  .passthrough() as z.ZodType<PersonaMessagingMessagingPost>;
export const PersonaMessagingMessagingPostCommentSchema: z.ZodType<PersonaMessagingMessagingPostComment> =
  z
    .object({
      id: z.string().max(200),
      author: z.lazy(() => PersonaMessagingMessagingPersonSchema),
      parts: z.array(z.lazy(() => PersonaMessagingMessagingPartSchema)).max(500),
      created_at: z.string().optional(),
      hot: z.boolean().optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingPostComment>;
export const PersonaMessagingMessagingPostCommentsSchema: z.ZodType<PersonaMessagingMessagingPostComments> =
  z
    .object({
      comments: z.array(z.lazy(() => PersonaMessagingMessagingPostCommentSchema)).max(500),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingPostComments>;
export const PersonaMessagingMessagingChangedSchema: z.ZodType<PersonaMessagingMessagingChanged> = z
  .object({
    source: z.string(),
    conversations: z.array(z.string().max(200)).max(500).optional(),
    account: z.string().optional(),
    settings_changed: z.boolean().optional(),
  })
  .passthrough() as z.ZodType<PersonaMessagingMessagingChanged>;
export const PersonaMessagingMessagingConversationRefSchema: z.ZodType<PersonaMessagingMessagingConversationRef> =
  z
    .object({
      source: z.string().min(1).max(32),
      id: z.string().min(1).max(200),
      account: z.string().max(200).optional(),
      start_position: z.lazy(() => PersonaMessagingMessagingPositionSchema).optional(),
      read_position: z.lazy(() => PersonaMessagingMessagingPositionSchema).optional(),
      mention_position: z.lazy(() => PersonaMessagingMessagingPositionSchema).optional(),
    })
    .passthrough() as z.ZodType<PersonaMessagingMessagingConversationRef>;
export const PersonaMessagingMessagingErrorSchema: z.ZodType<PersonaMessagingMessagingError> = z
  .object({
    error: z.string().max(2000),
    code: z
      .union([
        z.literal("not_signed_in"),
        z.literal("account_changed"),
        z.literal("input_required"),
        z.literal("result_unknown"),
        z.literal("unsupported"),
        z.literal("rate_limited"),
        z.literal("op_id_reused"),
        z.literal("not_found"),
        z.literal("extension_bad_response"),
      ])
      .optional(),
    view: z.lazy(() => PersonaViewViewSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaMessagingMessagingError>;
export const PersonaProtocolFrameSchema: z.ZodType<PersonaProtocolFrame> = z
  .object({
    id: z.string().optional(),
    method: z.string().optional(),
    event: z.string().optional(),
    params: z.unknown().optional(),
    result: z.unknown().optional(),
    error: z.lazy(() => PersonaProtocolRPCErrorSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolFrame>;
export const PersonaProtocolRPCErrorSchema: z.ZodType<PersonaProtocolRPCError> = z
  .object({ message: z.string(), code: z.string().optional(), data: z.unknown().optional() })
  .passthrough() as z.ZodType<PersonaProtocolRPCError>;
export const PersonaProtocolErrorCodeSchema: z.ZodType<PersonaProtocolErrorCode> = z.union([
  z.literal("not_initialized"),
  z.literal("unknown_method"),
  z.literal("wrong_protocol"),
  z.literal("no_capability"),
  z.literal("no_contribution"),
  z.literal("permission_denied"),
  z.literal("browser_site_denied"),
  z.literal("browser_site_guard_unavailable"),
  z.literal("timeout"),
  z.literal("unsupported"),
]) as z.ZodType<PersonaProtocolErrorCode>;
export const PersonaProtocolMethodSchema: z.ZodType<PersonaProtocolMethod> = z.union([
  z.literal("initialize"),
  z.literal("ping"),
  z.literal("manifest"),
]) as z.ZodType<PersonaProtocolMethod>;
export const PersonaProtocolAuthStateSchema: z.ZodType<PersonaProtocolAuthState> = z.union([
  z.literal("signed_out"),
  z.literal("pending"),
  z.literal("signed_in"),
  z.literal("expired"),
  z.literal("error"),
]) as z.ZodType<PersonaProtocolAuthState>;
export const PersonaProtocolAuthStatusSchema: z.ZodType<PersonaProtocolAuthStatus> = z
  .object({
    state: z.lazy(() => PersonaProtocolAuthStateSchema),
    account: z.string().optional(),
    message: z.string().optional(),
    expires_at: z.string().optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolAuthStatus>;
export const PersonaProtocolAuthPromptKindSchema: z.ZodType<PersonaProtocolAuthPromptKind> =
  z.union([
    z.literal("device_code"),
    z.literal("qr"),
    z.literal("loopback_oauth"),
  ]) as z.ZodType<PersonaProtocolAuthPromptKind>;
export const PersonaProtocolAuthPromptStateSchema: z.ZodType<PersonaProtocolAuthPromptState> =
  z.string() as z.ZodType<PersonaProtocolAuthPromptState>;
export const PersonaProtocolAuthStepParamsSchema: z.ZodType<PersonaProtocolAuthStepParams> = z
  .object({
    step: z.string(),
    values: z.object({}).catchall(z.string()).optional(),
    callback_url: z.string().max(2048).optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolAuthStepParams>;
export const PersonaProtocolAuthFieldSchema: z.ZodType<PersonaProtocolAuthField> = z
  .object({
    name: z.string(),
    label: z.string(),
    secret: z.boolean().optional(),
    placeholder: z.string().optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolAuthField>;
export const PersonaProtocolAuthPromptSchema: z.ZodType<PersonaProtocolAuthPrompt> = z
  .object({
    step: z.string().optional(),
    fields: z.array(z.lazy(() => PersonaProtocolAuthFieldSchema)).optional(),
    kind: z.lazy(() => PersonaProtocolAuthPromptKindSchema).optional(),
    url: z.string().optional(),
    state: z.string().max(512).optional(),
    user_code: z.string().optional(),
    interval: z.number().int().optional(),
    hint: z.string().optional(),
    error: z.string().optional(),
    done: z.boolean().optional(),
    account: z.string().optional(),
    expires_at: z.string().optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolAuthPrompt>;
export const PersonaProtocolSettingsCheckParamsSchema: z.ZodType<PersonaProtocolSettingsCheckParams> =
  z
    .object({
      config: z.unknown(),
      secrets: z.object({}).catchall(z.string()),
      proxy: z.string().optional(),
    })
    .passthrough() as z.ZodType<PersonaProtocolSettingsCheckParams>;
export const PersonaProtocolSettingsCheckResultSchema: z.ZodType<PersonaProtocolSettingsCheckResult> =
  z
    .object({ ok: z.boolean(), error: z.string().optional() })
    .passthrough() as z.ZodType<PersonaProtocolSettingsCheckResult>;
export const PersonaProtocolHubRoleSchema: z.ZodType<PersonaProtocolHubRole> = z.union([
  z.literal("center"),
  z.literal("member"),
]) as z.ZodType<PersonaProtocolHubRole>;
export const PersonaProtocolHubCapabilitySchema: z.ZodType<PersonaProtocolHubCapability> = z.union([
  z.literal("inbox_group"),
  z.literal("inbox_group_state"),
  z.literal("tool_images"),
  z.literal("tool_views"),
  z.literal("release_entities"),
  z.literal("memory_applicability"),
  z.literal("memory_applicability_reincluded"),
  z.literal("assistant_session_places"),
  z.literal("style_cards"),
]) as z.ZodType<PersonaProtocolHubCapability>;
export const PersonaProtocolInitializeParamsSchema: z.ZodType<PersonaProtocolInitializeParams> = z
  .object({
    protocol: z.literal(1),
    hub: z.lazy(() => PersonaProtocolHubInfoSchema),
    extension: z.lazy(() => PersonaProtocolExtensionInfoSchema).optional(),
    plugin: z.lazy(() => PersonaProtocolExtensionInfoSchema).optional(),
    config: z.unknown().optional(),
    inbox_visibility: z.unknown().optional(),
    secrets: z.object({}).catchall(z.string()).optional(),
    granted: z.lazy(() => PersonaManifestPermissionsSchema),
    active: z.object({}).catchall(z.array(z.string())).optional(),
    contributions_to_me: z
      .object({})
      .catchall(z.array(z.lazy(() => PersonaProtocolExportedContributionSchema)))
      .optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolInitializeParams>;
export const PersonaProtocolExportedContributionSchema: z.ZodType<PersonaProtocolExportedContribution> =
  z
    .object({ extension: z.string(), item: z.unknown() })
    .passthrough() as z.ZodType<PersonaProtocolExportedContribution>;
export const PersonaProtocolHubInfoSchema: z.ZodType<PersonaProtocolHubInfo> = z
  .object({
    build: z.number().int(),
    extension_points: z.object({}).catchall(z.number().int()),
    role: z.lazy(() => PersonaProtocolHubRoleSchema).optional(),
    timezone: z.string().optional(),
    locale: z.string().optional(),
    capabilities: z.array(z.string()).optional(),
    url: z.string().optional(),
    token: z.string().optional(),
    scopes: z.array(z.string()).optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolHubInfo>;
export const PersonaProtocolExtensionInfoSchema: z.ZodType<PersonaProtocolExtensionInfo> = z
  .object({
    id: z.string(),
    version: z.string(),
    dir: z.string().optional(),
    data_dir: z.string().optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolExtensionInfo>;
export const PersonaProtocolInitializeResultSchema: z.ZodType<PersonaProtocolInitializeResult> = z
  .object({
    protocol: z.literal(1),
    id: z.string(),
    version: z.string(),
    contributes: z.object({}).catchall(z.unknown()).optional(),
    ui_page_cancellation: z.literal(1).optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolInitializeResult>;
export const PersonaProtocolViewerDeviceIDSchema: z.ZodType<PersonaProtocolViewerDeviceID> =
  z.string() as z.ZodType<PersonaProtocolViewerDeviceID>;
export const PersonaProtocolUIParamsSchema: z.ZodType<PersonaProtocolUIParams> = z
  .object({
    contribution: z.string(),
    state: z.string(),
    action: z.string().optional(),
    values: z.object({}).catchall(z.string()).optional(),
    owner_ui_token: z.string().optional(),
    placement: z.lazy(() => PersonaViewPlacementSchema),
    size: z.lazy(() => PersonaViewSizeSchema),
    ui_version: z.number().int(),
    tz: z.string().optional(),
    locale: z.string().optional(),
    platform: z.lazy(() => PersonaViewPlatformSchema).optional(),
    viewer_device_id: z.lazy(() => PersonaProtocolViewerDeviceIDSchema).optional(),
    machine: z.lazy(() => PersonaProtocolUIMachineSchema).optional(),
    launcher: z.lazy(() => PersonaProtocolUILauncherSchema).optional(),
    item: z.lazy(() => PersonaProtocolUIInboxItemSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolUIParams>;
export const PersonaProtocolUIImageParamsSchema: z.ZodType<PersonaProtocolUIImageParams> = z
  .object({
    contribution: z.string(),
    ref: z.string().min(1).max(256),
    width: z.number().int().min(0).max(8192).optional(),
    placement: z.lazy(() => PersonaViewPlacementSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolUIImageParams>;
export const PersonaProtocolUIImageSchema: z.ZodType<PersonaProtocolUIImage> = z
  .object({
    mime: z.string().max(64),
    data: z.string().min(1),
    max_age: z.number().int().min(0).max(86400).optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolUIImage>;
export const PersonaProtocolUIMachineSchema: z.ZodType<PersonaProtocolUIMachine> = z
  .object({ id: z.string(), name: z.string(), os: z.string().optional(), online: z.boolean() })
  .passthrough() as z.ZodType<PersonaProtocolUIMachine>;
export const PersonaProtocolUILauncherSchema: z.ZodType<PersonaProtocolUILauncher> = z
  .object({ name: z.string(), base_url: z.string(), query_id: z.string() })
  .passthrough() as z.ZodType<PersonaProtocolUILauncher>;
export const PersonaProtocolUIInboxItemSchema: z.ZodType<PersonaProtocolUIInboxItem> = z
  .object({
    id: z.string(),
    title: z.string(),
    summary: z.string().optional(),
    tier: z.string().optional(),
    reason: z.string().optional(),
    done: z.boolean(),
    meta: z.unknown(),
    extra: z.object({}).catchall(z.unknown()).optional(),
    count: z.number().int().optional(),
    started_at: z.string().optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolUIInboxItem>;
export const PersonaProtocolBadgeEventSchema: z.ZodType<PersonaProtocolBadgeEvent> = z
  .object({
    contribution: z.string(),
    text: z.string().max(8).optional(),
    tone: z.lazy(() => PersonaViewToneSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolBadgeEvent>;
export const PersonaProtocolInvalidateEventSchema: z.ZodType<PersonaProtocolInvalidateEvent> = z
  .object({ contribution: z.string().optional() })
  .passthrough() as z.ZodType<PersonaProtocolInvalidateEvent>;
export const PersonaProtocolUIContextSchema: z.ZodType<PersonaProtocolUIContext> = z
  .object({
    launcher: z.string().optional(),
    machine: z.string().optional(),
    item: z.string().optional(),
    size: z.lazy(() => PersonaViewSizeSchema).optional(),
    tz: z.string().optional(),
    locale: z.string().optional(),
    platform: z.lazy(() => PersonaViewPlatformSchema).optional(),
    ui_version: z.number().int().optional(),
    unsupported: z.array(z.string().min(1).max(64)).max(32).optional(),
    stream: z.lazy(() => PersonaStreamUIStreamCapabilitySchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolUIContext>;
export const PersonaProtocolUIRequestSchema: z.ZodType<PersonaProtocolUIRequest> = z
  .object({
    context: z.lazy(() => PersonaProtocolUIContextSchema).optional(),
    state: z.string().optional(),
    action: z.string().optional(),
    values: z.object({}).catchall(z.string()).optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolUIRequest>;
export const PersonaProtocolUIPlaceSchema: z.ZodType<PersonaProtocolUIPlace> = z
  .object({
    extension: z.string().optional(),
    extension_name: z.string().optional(),
    plugin: z.string().optional(),
    plugin_name: z.string().optional(),
    id: z.string(),
    title: z.string(),
    placement: z.lazy(() => PersonaViewPlacementSchema),
    size: z.lazy(() => PersonaViewSizeSchema).optional(),
    icon: z.lazy(() => PersonaViewNavIconSchema).optional(),
    opens: z.string().optional(),
    badge: z.lazy(() => PersonaViewBadgeSchema).optional(),
    connector: z.string().optional(),
    group: z.lazy(() => PersonaManifestUIGroupSchema).optional(),
    icon_color: z.lazy(() => PersonaViewColorSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolUIPlace>;
export const PersonaProtocolUIPlacesSchema: z.ZodType<PersonaProtocolUIPlaces> = z
  .object({ ui: z.array(z.lazy(() => PersonaProtocolUIPlaceSchema)) })
  .passthrough() as z.ZodType<PersonaProtocolUIPlaces>;
export const PersonaProtocolWidgetPlaceSchema: z.ZodType<PersonaProtocolWidgetPlace> = z
  .object({
    extension: z.string(),
    extension_name: z.string().optional(),
    id: z.string(),
    title: z.string(),
    families: z.array(z.lazy(() => PersonaViewWidgetFamilySchema)),
    refresh_minutes: z.number().int(),
    opens: z.string().optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolWidgetPlace>;
export const PersonaProtocolWidgetPlacesSchema: z.ZodType<PersonaProtocolWidgetPlaces> = z
  .object({ widgets: z.array(z.lazy(() => PersonaProtocolWidgetPlaceSchema)) })
  .passthrough() as z.ZodType<PersonaProtocolWidgetPlaces>;
export const PersonaProtocolWidgetRequestSchema: z.ZodType<PersonaProtocolWidgetRequest> = z
  .object({ context: z.lazy(() => PersonaProtocolUIContextSchema).optional() })
  .passthrough() as z.ZodType<PersonaProtocolWidgetRequest>;
export const PersonaProtocolWidgetAnswerSchema: z.ZodType<PersonaProtocolWidgetAnswer> = z
  .object({ view: z.lazy(() => PersonaViewViewSchema), expires_at: z.string() })
  .passthrough() as z.ZodType<PersonaProtocolWidgetAnswer>;
export const PersonaProtocolDeviceWidgetSchema: z.ZodType<PersonaProtocolDeviceWidget> = z
  .object({
    extension: z.string(),
    id: z.string(),
    family: z.lazy(() => PersonaViewWidgetFamilySchema),
  })
  .passthrough() as z.ZodType<PersonaProtocolDeviceWidget>;
export const PersonaProtocolDeviceWidgetsSchema: z.ZodType<PersonaProtocolDeviceWidgets> = z
  .object({ widgets: z.array(z.lazy(() => PersonaProtocolDeviceWidgetSchema)) })
  .passthrough() as z.ZodType<PersonaProtocolDeviceWidgets>;
export const PersonaProtocolWidgetPushSchema: z.ZodType<PersonaProtocolWidgetPush> = z
  .object({ extension: z.string(), id: z.string() })
  .passthrough() as z.ZodType<PersonaProtocolWidgetPush>;
export const PersonaProtocolShortcutPlaceSchema: z.ZodType<PersonaProtocolShortcutPlace> = z
  .object({
    extension: z.string(),
    extension_name: z.string().optional(),
    id: z.string(),
    title: z.string(),
    description: z.string().optional(),
    params: z.array(z.lazy(() => PersonaManifestShortcutParamSchema)).optional(),
    ui: z.string().optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolShortcutPlace>;
export const PersonaProtocolShortcutPlacesSchema: z.ZodType<PersonaProtocolShortcutPlaces> = z
  .object({ shortcuts: z.array(z.lazy(() => PersonaProtocolShortcutPlaceSchema)) })
  .passthrough() as z.ZodType<PersonaProtocolShortcutPlaces>;
export const PersonaProtocolShortcutRequestSchema: z.ZodType<PersonaProtocolShortcutRequest> = z
  .object({
    values: z.object({}).catchall(z.string()).optional(),
    context: z.lazy(() => PersonaProtocolUIContextSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolShortcutRequest>;
export const PersonaProtocolShortcutRunParamsSchema: z.ZodType<PersonaProtocolShortcutRunParams> = z
  .object({
    contribution: z.string(),
    values: z.object({}).catchall(z.string()),
    ui_version: z.number().int(),
    tz: z.string().optional(),
    locale: z.string().optional(),
    platform: z.lazy(() => PersonaViewPlatformSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolShortcutRunParams>;
export const PersonaProtocolShortcutResultSchema: z.ZodType<PersonaProtocolShortcutResult> = z
  .object({
    text: z.string().max(2000).optional(),
    view: z.lazy(() => PersonaViewViewSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolShortcutResult>;
export const PersonaProtocolNotifyActionSchema: z.ZodType<PersonaProtocolNotifyAction> = z
  .object({
    id: z.string().min(1).max(128),
    title: z.string().min(1).max(40),
    role: z.lazy(() => PersonaViewButtonRoleSchema).optional(),
    foreground: z.boolean().optional(),
    input: z.lazy(() => PersonaProtocolNotifyActionInputSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolNotifyAction>;
export const PersonaProtocolNotifyActionInputSchema: z.ZodType<PersonaProtocolNotifyActionInput> = z
  .object({ placeholder: z.string().max(80).optional() })
  .passthrough() as z.ZodType<PersonaProtocolNotifyActionInput>;
export const PersonaProtocolErrorSourceSchema: z.ZodType<PersonaProtocolErrorSource> = z.union([
  z.literal("hub"),
  z.literal("manager"),
  z.literal("web"),
  z.literal("android"),
  z.literal("ios"),
  z.literal("mac"),
  z.literal("watch"),
  z.literal("vision"),
]) as z.ZodType<PersonaProtocolErrorSource>;
export const PersonaProtocolErrorKindSchema: z.ZodType<PersonaProtocolErrorKind> = z.union([
  z.literal("exception"),
  z.literal("crash"),
  z.literal("anr"),
  z.literal("panic"),
  z.literal("log"),
]) as z.ZodType<PersonaProtocolErrorKind>;
export const PersonaProtocolErrorLevelSchema: z.ZodType<PersonaProtocolErrorLevel> = z.union([
  z.literal("fatal"),
  z.literal("error"),
  z.literal("warning"),
]) as z.ZodType<PersonaProtocolErrorLevel>;
export const PersonaProtocolErrorFrameSchema: z.ZodType<PersonaProtocolErrorFrame> = z
  .object({
    function: z.string().max(256).optional(),
    module: z.string().max(256).optional(),
    file: z.string().max(256).optional(),
    line: z.number().int().min(0).optional(),
    column: z.number().int().min(0).optional(),
    in_app: z.boolean().optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolErrorFrame>;
export const PersonaProtocolErrorExceptionSchema: z.ZodType<PersonaProtocolErrorException> = z
  .object({
    type: z.string().max(256),
    value: z.string().max(1024).optional(),
    frames: z
      .array(z.lazy(() => PersonaProtocolErrorFrameSchema))
      .max(64)
      .optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolErrorException>;
export const PersonaProtocolErrorBreadcrumbSchema: z.ZodType<PersonaProtocolErrorBreadcrumb> = z
  .object({
    time: z.string().optional(),
    category: z.string().max(64),
    message: z.string().max(200).optional(),
    level: z.string().max(16).optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolErrorBreadcrumb>;
export const PersonaProtocolErrorReportSchema: z.ZodType<PersonaProtocolErrorReport> = z
  .object({
    id: z.string().min(1).max(64),
    source: z.lazy(() => PersonaProtocolErrorSourceSchema),
    kind: z.lazy(() => PersonaProtocolErrorKindSchema),
    level: z.lazy(() => PersonaProtocolErrorLevelSchema),
    time: z.string(),
    release: z.string().max(64).optional(),
    build: z.string().max(64).optional(),
    commit: z.string().max(64).optional(),
    os: z.string().max(32).optional(),
    os_version: z.string().max(64).optional(),
    device_model: z.string().max(64).optional(),
    message: z.string().max(1024).optional(),
    exceptions: z
      .array(z.lazy(() => PersonaProtocolErrorExceptionSchema))
      .max(5)
      .optional(),
    breadcrumbs: z
      .array(z.lazy(() => PersonaProtocolErrorBreadcrumbSchema))
      .max(30)
      .optional(),
    tags: z
      .object({})
      .catchall(z.string().max(64))
      .refine((v) => Object.keys(v).length <= 16)
      .optional(),
    previous_launch: z.boolean().optional(),
    fingerprint: z.string().optional(),
    count: z.number().int().min(1).optional(),
    received_at: z.string().optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolErrorReport>;
export const PersonaProtocolErrorReportsDeliverSchema: z.ZodType<PersonaProtocolErrorReportsDeliver> =
  z
    .object({
      contribution: z.string(),
      reports: z.array(z.lazy(() => PersonaProtocolErrorReportSchema)),
    })
    .passthrough() as z.ZodType<PersonaProtocolErrorReportsDeliver>;
export const PersonaProtocolAuthRelayCompleteParamsSchema: z.ZodType<PersonaProtocolAuthRelayCompleteParams> =
  z
    .object({ contribution: z.string(), url: z.string().max(4096) })
    .passthrough() as z.ZodType<PersonaProtocolAuthRelayCompleteParams>;
export const PersonaProtocolAuthRelayStatusSchema: z.ZodType<PersonaProtocolAuthRelayStatus> =
  z.union([
    z.literal("done"),
    z.literal("manual"),
    z.literal("failed"),
  ]) as z.ZodType<PersonaProtocolAuthRelayStatus>;
export const PersonaProtocolAuthRelayReasonSchema: z.ZodType<PersonaProtocolAuthRelayReason> =
  z.union([
    z.literal("not_handled"),
    z.literal("not_signed_in"),
    z.literal("new_permissions"),
    z.literal("app_not_allowed"),
    z.literal("unknown_page"),
    z.literal("unavailable"),
    z.literal("not_confirmed"),
    z.literal("expired"),
  ]) as z.ZodType<PersonaProtocolAuthRelayReason>;
export const PersonaProtocolAuthRelayResultSchema: z.ZodType<PersonaProtocolAuthRelayResult> = z
  .object({
    status: z.lazy(() => PersonaProtocolAuthRelayStatusSchema),
    app: z.string().max(80).optional(),
    reason: z.lazy(() => PersonaProtocolAuthRelayReasonSchema).optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolAuthRelayResult>;
export const PersonaProtocolTextLookupStateParamsSchema: z.ZodType<PersonaProtocolTextLookupStateParams> =
  z
    .object({ contribution: z.string() })
    .passthrough() as z.ZodType<PersonaProtocolTextLookupStateParams>;
export const PersonaProtocolTextLookupStateResultSchema: z.ZodType<PersonaProtocolTextLookupStateResult> =
  z
    .object({
      underline_saved: z.boolean(),
      words: z.array(z.string().max(64)).max(5000).optional(),
    })
    .passthrough() as z.ZodType<PersonaProtocolTextLookupStateResult>;
export const PersonaProtocolTextLookupLookupParamsSchema: z.ZodType<PersonaProtocolTextLookupLookupParams> =
  z
    .object({
      contribution: z.string(),
      word: z.string().min(1).max(64),
      context: z.string().max(500).optional(),
      lang: z.string(),
      ui_lang: z.string(),
    })
    .passthrough() as z.ZodType<PersonaProtocolTextLookupLookupParams>;
export const PersonaProtocolTextLookupSenseSchema: z.ZodType<PersonaProtocolTextLookupSense> = z
  .object({ pos: z.string().max(40).optional(), text: z.string().max(500) })
  .passthrough() as z.ZodType<PersonaProtocolTextLookupSense>;
export const PersonaProtocolTextLookupLookupResultSchema: z.ZodType<PersonaProtocolTextLookupLookupResult> =
  z
    .object({
      found: z.boolean(),
      word: z.string().max(64),
      lemma: z.string().max(64).optional(),
      phonetic: z.string().max(80).optional(),
      senses: z
        .array(z.lazy(() => PersonaProtocolTextLookupSenseSchema))
        .max(20)
        .optional(),
      saved: z.boolean(),
    })
    .passthrough() as z.ZodType<PersonaProtocolTextLookupLookupResult>;
export const PersonaProtocolTextLookupSaveParamsSchema: z.ZodType<PersonaProtocolTextLookupSaveParams> =
  z
    .object({
      contribution: z.string(),
      word: z.string().min(1).max(64),
      context: z.string().max(500).optional(),
      source: z.string().max(200).optional(),
    })
    .passthrough() as z.ZodType<PersonaProtocolTextLookupSaveParams>;
export const PersonaProtocolTextLookupRemoveParamsSchema: z.ZodType<PersonaProtocolTextLookupRemoveParams> =
  z
    .object({ contribution: z.string(), word: z.string().min(1).max(64) })
    .passthrough() as z.ZodType<PersonaProtocolTextLookupRemoveParams>;
export const PersonaProtocolTextLookupSavedResultSchema: z.ZodType<PersonaProtocolTextLookupSavedResult> =
  z.object({ saved: z.boolean() }).passthrough() as z.ZodType<PersonaProtocolTextLookupSavedResult>;
export const PersonaProtocolSecretPurposeSchema: z.ZodType<PersonaProtocolSecretPurpose> = z
  .object({
    kind: z.union([
      z.literal("extension"),
      z.literal("launcher"),
      z.literal("agent_run"),
      z.literal("fill"),
    ]),
    id: z.string().max(200),
    machine: z.string().max(200).optional(),
    session: z.string().max(200).optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolSecretPurpose>;
export const PersonaProtocolSecretsDescribeParamsSchema: z.ZodType<PersonaProtocolSecretsDescribeParams> =
  z
    .object({ contribution: z.string(), reference: z.string().max(1024) })
    .passthrough() as z.ZodType<PersonaProtocolSecretsDescribeParams>;
export const PersonaProtocolSecretsDescribeResultSchema: z.ZodType<PersonaProtocolSecretsDescribeResult> =
  z
    .object({
      title: z.string().min(1).max(200),
      detail: z.string().max(200).optional(),
      websites: z.array(z.string().max(2048)).max(50).optional(),
      kind: z.lazy(() => PersonaProtocolSecretFieldKindSchema).optional(),
    })
    .passthrough() as z.ZodType<PersonaProtocolSecretsDescribeResult>;
export const PersonaProtocolSecretFieldKindSchema: z.ZodType<PersonaProtocolSecretFieldKind> =
  z.union([
    z.literal("concealed"),
    z.literal("otp"),
    z.literal("text"),
  ]) as z.ZodType<PersonaProtocolSecretFieldKind>;
export const PersonaProtocolSecretsResolveParamsSchema: z.ZodType<PersonaProtocolSecretsResolveParams> =
  z
    .object({
      contribution: z.string(),
      reference: z.string().max(1024),
      purpose: z.lazy(() => PersonaProtocolSecretPurposeSchema),
      quiet: z.boolean().optional(),
    })
    .passthrough() as z.ZodType<PersonaProtocolSecretsResolveParams>;
export const PersonaProtocolSecretsResolveResultSchema: z.ZodType<PersonaProtocolSecretsResolveResult> =
  z
    .object({ value: z.string().min(1).max(16384) })
    .passthrough() as z.ZodType<PersonaProtocolSecretsResolveResult>;
export const PersonaProtocolSecretStoreFieldSchema: z.ZodType<PersonaProtocolSecretStoreField> = z
  .object({
    name: z.string().max(80),
    type: z.union([z.literal("STRING"), z.literal("CONCEALED"), z.literal("OTP")]).optional(),
    delete: z.boolean().optional(),
    keep_value: z.boolean().optional(),
  })
  .strict() as z.ZodType<PersonaProtocolSecretStoreField>;
export const PersonaProtocolSecretStoreTargetSchema: z.ZodType<PersonaProtocolSecretStoreTarget> = z
  .object({
    operation: z.union([z.literal("create"), z.literal("edit")]),
    vault: z.string().max(120),
    item: z.string().max(120).optional(),
    title: z.string().max(200).optional(),
    category: z.string().max(40).optional(),
    fields: z
      .array(z.lazy(() => PersonaProtocolSecretStoreFieldSchema))
      .min(1)
      .max(16),
  })
  .strict() as z.ZodType<PersonaProtocolSecretStoreTarget>;
export const PersonaProtocolSecretStoreParamsSchema: z.ZodType<PersonaProtocolSecretStoreParams> = z
  .object({
    contribution: z.string().max(120).optional(),
    phase: z.union([z.literal("describe"), z.literal("prepare"), z.literal("commit")]),
    target: z.lazy(() => PersonaProtocolSecretStoreTargetSchema),
    machine: z.string().max(120),
    session: z.string().max(200),
    key_id: z.string().max(100).optional(),
    sealed: z.string().max(550000).optional(),
  })
  .strict() as z.ZodType<PersonaProtocolSecretStoreParams>;
export const PersonaProtocolSecretStoreResultSchema: z.ZodType<PersonaProtocolSecretStoreResult> = z
  .object({
    target: z.lazy(() => PersonaProtocolSecretStoreTargetSchema),
    vault_name: z.string().max(120).optional(),
    key: z.string().max(200).optional(),
    key_id: z.string().max(100).optional(),
    references: z.object({}).catchall(z.string().max(1024)).optional(),
  })
  .strict() as z.ZodType<PersonaProtocolSecretStoreResult>;
export const PersonaProtocolSecretsUsedEventSchema: z.ZodType<PersonaProtocolSecretsUsedEvent> = z
  .object({
    contribution: z.string(),
    reference: z.string().max(1024),
    purpose: z.lazy(() => PersonaProtocolSecretPurposeSchema),
    at: z.string(),
    approved_by: z.string().max(200).optional(),
  })
  .passthrough() as z.ZodType<PersonaProtocolSecretsUsedEvent>;
export const PersonaProtocolExtensionNotificationSchema: z.ZodType<PersonaProtocolExtensionNotification> =
  z
    .object({
      extension: z.string(),
      ui: z.string().optional(),
      state: z.string().optional(),
      actions: z
        .array(z.lazy(() => PersonaProtocolNotifyActionSchema))
        .max(3)
        .optional(),
      category: z.lazy(() => PersonaManifestNotificationCategoryIDSchema).optional(),
    })
    .passthrough() as z.ZodType<PersonaProtocolExtensionNotification>;
export const PersonaStreamUIStreamItemSchema: z.ZodType<PersonaStreamUIStreamItem> = z
  .lazy(() => PersonaViewComponentSchema)
  .and(
    z
      .object({ key: z.lazy(() => PersonaStreamUIStreamKeySchema) })
      .passthrough()
      .and(
        z.union([
          z
            .lazy(() => PersonaViewTextComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  text: z.unknown().optional(),
                  style: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewMetricComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  label: z.unknown().optional(),
                  value: z.unknown().optional(),
                  detail: z.unknown().optional(),
                  tone: z.unknown().optional(),
                  icon: z.unknown().optional(),
                  icon_color: z.unknown().optional(),
                  spark: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewProgressComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  label: z.unknown().optional(),
                  ratio: z.unknown().optional(),
                  detail: z.unknown().optional(),
                  tone: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewRowComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  title: z.unknown().optional(),
                  subtitle: z.unknown().optional(),
                  value: z.unknown().optional(),
                  badge: z.unknown().optional(),
                  action: z.unknown().optional(),
                  icon: z.unknown().optional(),
                  avatar: z.unknown().optional(),
                  thumbnail: z.unknown().optional(),
                  icon_color: z.unknown().optional(),
                  control: z.unknown().optional(),
                  actions: z.unknown().optional(),
                  spark: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewButtonComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  title: z.unknown().optional(),
                  action: z.unknown().optional(),
                  role: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewLinkComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  title: z.unknown().optional(),
                  url: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewFieldComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  name: z.unknown().optional(),
                  label: z.unknown().optional(),
                  kind: z.unknown().optional(),
                  value: z.unknown().optional(),
                  choices: z.unknown().optional(),
                  placeholder: z.unknown().optional(),
                  earliest: z.unknown().optional(),
                  latest: z.unknown().optional(),
                  detail: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewDividerComponentSchema)
            .and(z.object({ type: z.unknown().optional(), key: z.unknown().optional() }).strict()),
          z
            .lazy(() => PersonaViewChartComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  kind: z.unknown().optional(),
                  series: z.unknown().optional(),
                  title: z.unknown().optional(),
                  unit: z.unknown().optional(),
                  stacked: z.unknown().optional(),
                  detail: z.unknown().optional(),
                  center: z.unknown().optional(),
                  rising: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewStatGridComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  stats: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewSegmentedComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  name: z.unknown().optional(),
                  choices: z.unknown().optional(),
                  value: z.unknown().optional(),
                  action: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewMarkdownComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  text: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewTableComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  columns: z.unknown().optional(),
                  rows: z.unknown().optional(),
                  caption: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewEmptyComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  title: z.unknown().optional(),
                  detail: z.unknown().optional(),
                  icon: z.unknown().optional(),
                  button: z.unknown().optional(),
                  icon_color: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewLoadingComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  title: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewHeaderComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  title: z.unknown().optional(),
                  subtitle: z.unknown().optional(),
                  badges: z.unknown().optional(),
                  facts: z.unknown().optional(),
                  avatar: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewBreadcrumbComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  crumbs: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewFileTreeComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  entries: z.unknown().optional(),
                  selected: z.unknown().optional(),
                  action: z.unknown().optional(),
                  expand: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewCodeComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  path: z.unknown().optional(),
                  language: z.unknown().optional(),
                  text: z.unknown().optional(),
                  start_line: z.unknown().optional(),
                  highlight: z.unknown().optional(),
                  truncated: z.unknown().optional(),
                  load: z.unknown().optional(),
                  line_url: z.unknown().optional(),
                  navigate: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewDiffComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  path: z.unknown().optional(),
                  old_path: z.unknown().optional(),
                  status: z.unknown().optional(),
                  language: z.unknown().optional(),
                  additions: z.unknown().optional(),
                  deletions: z.unknown().optional(),
                  binary: z.unknown().optional(),
                  collapsed: z.unknown().optional(),
                  hunks: z.unknown().optional(),
                  threads: z.unknown().optional(),
                  load: z.unknown().optional(),
                  expand: z.unknown().optional(),
                  comment: z.unknown().optional(),
                  context: z.unknown().optional(),
                  viewed: z.unknown().optional(),
                  mark_viewed: z.unknown().optional(),
                  revision: z.unknown().optional(),
                  generated: z.unknown().optional(),
                  similarity: z.unknown().optional(),
                  draft: z.unknown().optional(),
                  suggestions: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewCommentThreadComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  title: z.unknown().optional(),
                  comments: z.unknown().optional(),
                  resolved: z.unknown().optional(),
                  reply: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewComposerComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  name: z.unknown().optional(),
                  placeholder: z.unknown().optional(),
                  value: z.unknown().optional(),
                  buttons: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewImageComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  src: z.unknown().optional(),
                  alt: z.unknown().optional(),
                  caption: z.unknown().optional(),
                  aspect: z.unknown().optional(),
                  fit: z.unknown().optional(),
                  no_zoom: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewGridComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  tiles: z.unknown().optional(),
                  max_columns: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewCarouselComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  title: z.unknown().optional(),
                  tiles: z.unknown().optional(),
                  width: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewGraphComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  nodes: z.unknown().optional(),
                  edges: z.unknown().optional(),
                  layout: z.unknown().optional(),
                  direction: z.unknown().optional(),
                  selected: z.unknown().optional(),
                  folded: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewSceneComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  alt: z.unknown().optional(),
                  caption: z.unknown().optional(),
                  poster: z.unknown().optional(),
                  camera: z.unknown().optional(),
                  shapes: z.unknown().optional(),
                  labels: z.unknown().optional(),
                  pins: z.unknown().optional(),
                })
                .strict(),
            ),
          z
            .lazy(() => PersonaViewMapComponentSchema)
            .and(
              z
                .object({
                  type: z.unknown().optional(),
                  key: z.unknown().optional(),
                  title: z.unknown().optional(),
                  alt: z.unknown().optional(),
                  caption: z.unknown().optional(),
                  aspect: z.unknown().optional(),
                  viewport: z.unknown().optional(),
                  markers: z.unknown().optional(),
                  routes: z.unknown().optional(),
                  links: z.unknown().optional(),
                  static: z.unknown().optional(),
                  show_list: z.unknown().optional(),
                })
                .strict(),
            ),
        ]),
      )
      .refine(
        (v) =>
          [
            z
              .lazy(() => PersonaViewTextComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    text: z.unknown().optional(),
                    style: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewMetricComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    label: z.unknown().optional(),
                    value: z.unknown().optional(),
                    detail: z.unknown().optional(),
                    tone: z.unknown().optional(),
                    icon: z.unknown().optional(),
                    icon_color: z.unknown().optional(),
                    spark: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewProgressComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    label: z.unknown().optional(),
                    ratio: z.unknown().optional(),
                    detail: z.unknown().optional(),
                    tone: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewRowComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    title: z.unknown().optional(),
                    subtitle: z.unknown().optional(),
                    value: z.unknown().optional(),
                    badge: z.unknown().optional(),
                    action: z.unknown().optional(),
                    icon: z.unknown().optional(),
                    avatar: z.unknown().optional(),
                    thumbnail: z.unknown().optional(),
                    icon_color: z.unknown().optional(),
                    control: z.unknown().optional(),
                    actions: z.unknown().optional(),
                    spark: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewButtonComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    title: z.unknown().optional(),
                    action: z.unknown().optional(),
                    role: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewLinkComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    title: z.unknown().optional(),
                    url: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewFieldComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    name: z.unknown().optional(),
                    label: z.unknown().optional(),
                    kind: z.unknown().optional(),
                    value: z.unknown().optional(),
                    choices: z.unknown().optional(),
                    placeholder: z.unknown().optional(),
                    earliest: z.unknown().optional(),
                    latest: z.unknown().optional(),
                    detail: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewDividerComponentSchema)
              .and(
                z.object({ type: z.unknown().optional(), key: z.unknown().optional() }).strict(),
              ),
            z
              .lazy(() => PersonaViewChartComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    kind: z.unknown().optional(),
                    series: z.unknown().optional(),
                    title: z.unknown().optional(),
                    unit: z.unknown().optional(),
                    stacked: z.unknown().optional(),
                    detail: z.unknown().optional(),
                    center: z.unknown().optional(),
                    rising: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewStatGridComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    stats: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewSegmentedComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    name: z.unknown().optional(),
                    choices: z.unknown().optional(),
                    value: z.unknown().optional(),
                    action: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewMarkdownComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    text: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewTableComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    columns: z.unknown().optional(),
                    rows: z.unknown().optional(),
                    caption: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewEmptyComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    title: z.unknown().optional(),
                    detail: z.unknown().optional(),
                    icon: z.unknown().optional(),
                    button: z.unknown().optional(),
                    icon_color: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewLoadingComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    title: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewHeaderComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    title: z.unknown().optional(),
                    subtitle: z.unknown().optional(),
                    badges: z.unknown().optional(),
                    facts: z.unknown().optional(),
                    avatar: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewBreadcrumbComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    crumbs: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewFileTreeComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    entries: z.unknown().optional(),
                    selected: z.unknown().optional(),
                    action: z.unknown().optional(),
                    expand: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewCodeComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    path: z.unknown().optional(),
                    language: z.unknown().optional(),
                    text: z.unknown().optional(),
                    start_line: z.unknown().optional(),
                    highlight: z.unknown().optional(),
                    truncated: z.unknown().optional(),
                    load: z.unknown().optional(),
                    line_url: z.unknown().optional(),
                    navigate: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewDiffComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    path: z.unknown().optional(),
                    old_path: z.unknown().optional(),
                    status: z.unknown().optional(),
                    language: z.unknown().optional(),
                    additions: z.unknown().optional(),
                    deletions: z.unknown().optional(),
                    binary: z.unknown().optional(),
                    collapsed: z.unknown().optional(),
                    hunks: z.unknown().optional(),
                    threads: z.unknown().optional(),
                    load: z.unknown().optional(),
                    expand: z.unknown().optional(),
                    comment: z.unknown().optional(),
                    context: z.unknown().optional(),
                    viewed: z.unknown().optional(),
                    mark_viewed: z.unknown().optional(),
                    revision: z.unknown().optional(),
                    generated: z.unknown().optional(),
                    similarity: z.unknown().optional(),
                    draft: z.unknown().optional(),
                    suggestions: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewCommentThreadComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    title: z.unknown().optional(),
                    comments: z.unknown().optional(),
                    resolved: z.unknown().optional(),
                    reply: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewComposerComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    name: z.unknown().optional(),
                    placeholder: z.unknown().optional(),
                    value: z.unknown().optional(),
                    buttons: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewImageComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    src: z.unknown().optional(),
                    alt: z.unknown().optional(),
                    caption: z.unknown().optional(),
                    aspect: z.unknown().optional(),
                    fit: z.unknown().optional(),
                    no_zoom: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewGridComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    tiles: z.unknown().optional(),
                    max_columns: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewCarouselComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    title: z.unknown().optional(),
                    tiles: z.unknown().optional(),
                    width: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewGraphComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    nodes: z.unknown().optional(),
                    edges: z.unknown().optional(),
                    layout: z.unknown().optional(),
                    direction: z.unknown().optional(),
                    selected: z.unknown().optional(),
                    folded: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewSceneComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    alt: z.unknown().optional(),
                    caption: z.unknown().optional(),
                    poster: z.unknown().optional(),
                    camera: z.unknown().optional(),
                    shapes: z.unknown().optional(),
                    labels: z.unknown().optional(),
                    pins: z.unknown().optional(),
                  })
                  .strict(),
              ),
            z
              .lazy(() => PersonaViewMapComponentSchema)
              .and(
                z
                  .object({
                    type: z.unknown().optional(),
                    key: z.unknown().optional(),
                    title: z.unknown().optional(),
                    alt: z.unknown().optional(),
                    caption: z.unknown().optional(),
                    aspect: z.unknown().optional(),
                    viewport: z.unknown().optional(),
                    markers: z.unknown().optional(),
                    routes: z.unknown().optional(),
                    links: z.unknown().optional(),
                    static: z.unknown().optional(),
                    show_list: z.unknown().optional(),
                  })
                  .strict(),
              ),
          ].filter((s) => s.safeParse(v).success).length === 1,
      ),
  ) as z.ZodType<PersonaStreamUIStreamItem>;
export const PersonaStreamUIStreamSectionSchema: z.ZodType<PersonaStreamUIStreamSection> = z
  .lazy(() => PersonaViewSectionSchema)
  .and(
    z
      .object({
        key: z.lazy(() => PersonaStreamUIStreamKeySchema),
        title: z.unknown().optional(),
        footer: z.unknown().optional(),
        items: z
          .array(z.lazy(() => PersonaStreamUIStreamItemSchema))
          .max(300)
          .optional(),
        more: z.unknown().optional(),
        pane: z.unknown().optional(),
        span: z.unknown().optional(),
        icon: z.unknown().optional(),
        icon_color: z.unknown().optional(),
        link: z.unknown().optional(),
        columns: z.unknown().optional(),
      })
      .strict(),
  ) as z.ZodType<PersonaStreamUIStreamSection>;
export const PersonaStreamUIStreamViewSchema: z.ZodType<PersonaStreamUIStreamView> = z
  .lazy(() => PersonaViewViewSchema)
  .and(
    z
      .object({
        title: z.unknown().optional(),
        sections: z
          .array(z.lazy(() => PersonaStreamUIStreamSectionSchema))
          .max(300)
          .optional(),
        state: z.string().max(16384).optional(),
        refresh_after: z.unknown().optional(),
        search: z.unknown().optional(),
        filter: z.unknown().optional(),
        tabs: z.unknown().optional(),
        layout: z.unknown().optional(),
        review: z.unknown().optional(),
        fallback: z.unknown().optional(),
        pages: z
          .object({})
          .passthrough()
          .refine((v) => Object.keys(v).length <= 0)
          .optional(),
      })
      .strict(),
  ) as z.ZodType<PersonaStreamUIStreamView>;
export const PersonaStreamUIStreamKeySchema: z.ZodType<PersonaStreamUIStreamKey> = z
  .string()
  .min(1)
  .max(128) as z.ZodType<PersonaStreamUIStreamKey>;
export const PersonaStreamUIStreamIDSchema: z.ZodType<PersonaStreamUIStreamID> = z
  .string()
  .min(1)
  .max(128) as z.ZodType<PersonaStreamUIStreamID>;
export const PersonaStreamUIStreamVersionSchema: z.ZodType<PersonaStreamUIStreamVersion> = z
  .number()
  .int()
  .min(1)
  .max(9007199254740991) as z.ZodType<PersonaStreamUIStreamVersion>;
export const PersonaStreamUIStreamScalarSchema: z.ZodType<PersonaStreamUIStreamScalar> = z
  .union([
    z.null(),
    z.boolean(),
    z.number().min(-9007199254740991).max(9007199254740991),
    z.string().max(4096),
  ])
  .refine(
    (v) =>
      [
        z.null(),
        z.boolean(),
        z.number().min(-9007199254740991).max(9007199254740991),
        z.string().max(4096),
      ].filter((s) => s.safeParse(v).success).length === 1,
  ) as z.ZodType<PersonaStreamUIStreamScalar>;
export const PersonaStreamUIStreamValueSchema: z.ZodType<PersonaStreamUIStreamValue> = z
  .union([
    z.lazy(() => PersonaStreamUIStreamScalarSchema),
    z.array(z.lazy(() => PersonaStreamUIStreamScalarSchema)).max(64),
    z
      .object({})
      .catchall(z.lazy(() => PersonaStreamUIStreamScalarSchema))
      .refine((v) => Object.keys(v).length <= 64)
      .refine((v) => Object.keys(v).every((k) => z.string().min(1).max(128).safeParse(k).success)),
  ])
  .refine(
    (v) =>
      [
        z.lazy(() => PersonaStreamUIStreamScalarSchema),
        z.array(z.lazy(() => PersonaStreamUIStreamScalarSchema)).max(64),
        z
          .object({})
          .catchall(z.lazy(() => PersonaStreamUIStreamScalarSchema))
          .refine((v) => Object.keys(v).length <= 64)
          .refine((v) =>
            Object.keys(v).every((k) => z.string().min(1).max(128).safeParse(k).success),
          ),
      ].filter((s) => s.safeParse(v).success).length === 1,
  ) as z.ZodType<PersonaStreamUIStreamValue>;
export const PersonaStreamUIStreamCapabilitySchema: z.ZodType<PersonaStreamUIStreamCapability> = z
  .object({
    protocol: z.literal(1),
    components: z
      .array(z.string().min(1).max(64))
      .max(64)
      .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length),
  })
  .strict() as z.ZodType<PersonaStreamUIStreamCapability>;
export const PersonaStreamUIStreamSnapshotSchema: z.ZodType<PersonaStreamUIStreamSnapshot> = z
  .object({
    protocol: z.literal(1),
    session: z.lazy(() => PersonaStreamUIStreamIDSchema),
    epoch: z.lazy(() => PersonaStreamUIStreamIDSchema),
    version: z.lazy(() => PersonaStreamUIStreamVersionSchema),
    root_key: z.lazy(() => PersonaStreamUIStreamKeySchema),
    view: z.lazy(() => PersonaStreamUIStreamViewSchema),
  })
  .strict() as z.ZodType<PersonaStreamUIStreamSnapshot>;
export const PersonaStreamUIStreamDeltaSchema: z.ZodType<PersonaStreamUIStreamDelta> = z
  .object({
    protocol: z.literal(1),
    session: z.lazy(() => PersonaStreamUIStreamIDSchema),
    epoch: z.lazy(() => PersonaStreamUIStreamIDSchema),
    base_version: z.lazy(() => PersonaStreamUIStreamVersionSchema),
    version: z.lazy(() => PersonaStreamUIStreamVersionSchema),
    operations: z.array(z.lazy(() => PersonaStreamUIStreamOperationSchema)).max(256),
  })
  .strict() as z.ZodType<PersonaStreamUIStreamDelta>;
export const PersonaStreamUIStreamEventSchema: z.ZodType<PersonaStreamUIStreamEvent> = z
  .object({
    protocol: z.literal(1),
    session: z.lazy(() => PersonaStreamUIStreamIDSchema),
    epoch: z.lazy(() => PersonaStreamUIStreamIDSchema),
    version: z.lazy(() => PersonaStreamUIStreamVersionSchema),
    event_id: z.lazy(() => PersonaStreamUIStreamIDSchema),
    key: z.lazy(() => PersonaStreamUIStreamKeySchema),
    action: z.lazy(() => PersonaStreamUIStreamIDSchema),
    event: z.union([z.literal("press"), z.literal("change"), z.literal("submit")]),
    value: z.lazy(() => PersonaStreamUIStreamValueSchema),
  })
  .strict() as z.ZodType<PersonaStreamUIStreamEvent>;
export const PersonaStreamUIStreamOperationSchema: z.ZodType<PersonaStreamUIStreamOperation> = z
  .union([
    z.lazy(() => PersonaStreamUIStreamReplaceSchema),
    z.lazy(() => PersonaStreamUIStreamInsertSchema),
    z.lazy(() => PersonaStreamUIStreamRemoveSchema),
    z.lazy(() => PersonaStreamUIStreamMoveSchema),
  ])
  .refine(
    (v) =>
      [
        z.lazy(() => PersonaStreamUIStreamReplaceSchema),
        z.lazy(() => PersonaStreamUIStreamInsertSchema),
        z.lazy(() => PersonaStreamUIStreamRemoveSchema),
        z.lazy(() => PersonaStreamUIStreamMoveSchema),
      ].filter((s) => s.safeParse(v).success).length === 1,
  ) as z.ZodType<PersonaStreamUIStreamOperation>;
export const PersonaStreamUIStreamReplaceSchema: z.ZodType<PersonaStreamUIStreamReplace> = z
  .object({
    op: z.literal("replace"),
    key: z.lazy(() => PersonaStreamUIStreamKeySchema),
    view: z.lazy(() => PersonaStreamUIStreamViewSchema).optional(),
    section: z.lazy(() => PersonaStreamUIStreamSectionSchema).optional(),
    item: z.lazy(() => PersonaStreamUIStreamItemSchema).optional(),
  })
  .strict()
  .and(
    z.union([
      z
        .object({ view: z.unknown() })
        .passthrough()
        .refine((v) => ["view"].every((k) => Object.hasOwn(v, k))),
      z
        .object({ section: z.unknown() })
        .passthrough()
        .refine((v) => ["section"].every((k) => Object.hasOwn(v, k))),
      z
        .object({ item: z.unknown() })
        .passthrough()
        .refine((v) => ["item"].every((k) => Object.hasOwn(v, k))),
    ]),
  )
  .refine(
    (v) =>
      [
        z
          .object({ view: z.unknown() })
          .passthrough()
          .refine((v) => ["view"].every((k) => Object.hasOwn(v, k))),
        z
          .object({ section: z.unknown() })
          .passthrough()
          .refine((v) => ["section"].every((k) => Object.hasOwn(v, k))),
        z
          .object({ item: z.unknown() })
          .passthrough()
          .refine((v) => ["item"].every((k) => Object.hasOwn(v, k))),
      ].filter((s) => s.safeParse(v).success).length === 1,
  ) as z.ZodType<PersonaStreamUIStreamReplace>;
export const PersonaStreamUIStreamInsertSchema: z.ZodType<PersonaStreamUIStreamInsert> = z
  .object({
    op: z.literal("insert"),
    parent: z.lazy(() => PersonaStreamUIStreamKeySchema),
    before: z.lazy(() => PersonaStreamUIStreamKeySchema).optional(),
    section: z.lazy(() => PersonaStreamUIStreamSectionSchema).optional(),
    item: z.lazy(() => PersonaStreamUIStreamItemSchema).optional(),
  })
  .strict()
  .and(
    z.union([
      z
        .object({ section: z.unknown() })
        .passthrough()
        .refine((v) => ["section"].every((k) => Object.hasOwn(v, k))),
      z
        .object({ item: z.unknown() })
        .passthrough()
        .refine((v) => ["item"].every((k) => Object.hasOwn(v, k))),
    ]),
  )
  .refine(
    (v) =>
      [
        z
          .object({ section: z.unknown() })
          .passthrough()
          .refine((v) => ["section"].every((k) => Object.hasOwn(v, k))),
        z
          .object({ item: z.unknown() })
          .passthrough()
          .refine((v) => ["item"].every((k) => Object.hasOwn(v, k))),
      ].filter((s) => s.safeParse(v).success).length === 1,
  ) as z.ZodType<PersonaStreamUIStreamInsert>;
export const PersonaStreamUIStreamRemoveSchema: z.ZodType<PersonaStreamUIStreamRemove> = z
  .object({ op: z.literal("remove"), key: z.lazy(() => PersonaStreamUIStreamKeySchema) })
  .strict() as z.ZodType<PersonaStreamUIStreamRemove>;
export const PersonaStreamUIStreamMoveSchema: z.ZodType<PersonaStreamUIStreamMove> = z
  .object({
    op: z.literal("move"),
    key: z.lazy(() => PersonaStreamUIStreamKeySchema),
    parent: z.lazy(() => PersonaStreamUIStreamKeySchema),
    before: z.lazy(() => PersonaStreamUIStreamKeySchema).optional(),
  })
  .strict() as z.ZodType<PersonaStreamUIStreamMove>;
export const PersonaStreamUIStreamRequestSchema: z.ZodType<PersonaStreamUIStreamRequest> = z
  .union([
    z.lazy(() => PersonaStreamUIStreamOpenRequestSchema),
    z.lazy(() => PersonaStreamUIStreamCloseRequestSchema),
    z.lazy(() => PersonaStreamUIStreamSuspendRequestSchema),
    z.lazy(() => PersonaStreamUIStreamResumeRequestSchema),
    z.lazy(() => PersonaStreamUIStreamEventRequestSchema),
    z.lazy(() => PersonaStreamUIStreamSnapshotRequestSchema),
  ])
  .refine(
    (v) =>
      [
        z.lazy(() => PersonaStreamUIStreamOpenRequestSchema),
        z.lazy(() => PersonaStreamUIStreamCloseRequestSchema),
        z.lazy(() => PersonaStreamUIStreamSuspendRequestSchema),
        z.lazy(() => PersonaStreamUIStreamResumeRequestSchema),
        z.lazy(() => PersonaStreamUIStreamEventRequestSchema),
        z.lazy(() => PersonaStreamUIStreamSnapshotRequestSchema),
      ].filter((s) => s.safeParse(v).success).length === 1,
  ) as z.ZodType<PersonaStreamUIStreamRequest>;
export const PersonaStreamUIStreamOpenRequestSchema: z.ZodType<PersonaStreamUIStreamOpenRequest> = z
  .object({
    request: z.literal("open"),
    protocol: z.literal(1),
    request_id: z.lazy(() => PersonaStreamUIStreamIDSchema),
    extension: z.lazy(() => PersonaStreamUIStreamIDSchema),
    contribution: z.lazy(() => PersonaStreamUIStreamIDSchema),
    context: z.lazy(() => PersonaProtocolUIContextSchema),
    state: z.string().max(16384),
  })
  .strict() as z.ZodType<PersonaStreamUIStreamOpenRequest>;
export const PersonaStreamUIStreamCloseRequestSchema: z.ZodType<PersonaStreamUIStreamCloseRequest> =
  z
    .object({
      request: z.literal("close"),
      protocol: z.literal(1),
      request_id: z.lazy(() => PersonaStreamUIStreamIDSchema),
      session: z.lazy(() => PersonaStreamUIStreamIDSchema),
      epoch: z.lazy(() => PersonaStreamUIStreamIDSchema),
    })
    .strict() as z.ZodType<PersonaStreamUIStreamCloseRequest>;
export const PersonaStreamUIStreamSuspendRequestSchema: z.ZodType<PersonaStreamUIStreamSuspendRequest> =
  z
    .object({
      request: z.literal("suspend"),
      protocol: z.literal(1),
      request_id: z.lazy(() => PersonaStreamUIStreamIDSchema),
      session: z.lazy(() => PersonaStreamUIStreamIDSchema),
      epoch: z.lazy(() => PersonaStreamUIStreamIDSchema),
    })
    .strict() as z.ZodType<PersonaStreamUIStreamSuspendRequest>;
export const PersonaStreamUIStreamResumeRequestSchema: z.ZodType<PersonaStreamUIStreamResumeRequest> =
  z
    .object({
      request: z.literal("resume"),
      protocol: z.literal(1),
      request_id: z.lazy(() => PersonaStreamUIStreamIDSchema),
      session: z.lazy(() => PersonaStreamUIStreamIDSchema),
      epoch: z.lazy(() => PersonaStreamUIStreamIDSchema),
      version: z.lazy(() => PersonaStreamUIStreamVersionSchema),
    })
    .strict() as z.ZodType<PersonaStreamUIStreamResumeRequest>;
export const PersonaStreamUIStreamEventRequestSchema: z.ZodType<PersonaStreamUIStreamEventRequest> =
  z
    .object({
      request: z.literal("event"),
      protocol: z.literal(1),
      request_id: z.lazy(() => PersonaStreamUIStreamIDSchema),
      interaction: z.lazy(() => PersonaStreamUIStreamEventSchema),
    })
    .strict() as z.ZodType<PersonaStreamUIStreamEventRequest>;
export const PersonaStreamUIStreamSnapshotRequestSchema: z.ZodType<PersonaStreamUIStreamSnapshotRequest> =
  z
    .object({
      request: z.literal("snapshot"),
      protocol: z.literal(1),
      request_id: z.lazy(() => PersonaStreamUIStreamIDSchema),
      session: z.lazy(() => PersonaStreamUIStreamIDSchema),
      epoch: z.lazy(() => PersonaStreamUIStreamIDSchema),
      version: z.lazy(() => PersonaStreamUIStreamVersionSchema),
    })
    .strict() as z.ZodType<PersonaStreamUIStreamSnapshotRequest>;
export const PersonaStreamUIStreamClientEnvelopeSchema: z.ZodType<PersonaStreamUIStreamClientEnvelope> =
  z
    .object({
      type: z.literal("extension_ui_stream"),
      manager: z.string().min(1).max(128).optional(),
      request: z.lazy(() => PersonaStreamUIStreamRequestSchema).optional(),
    })
    .strict()
    .and(
      z.union([
        z
          .object({ request: z.unknown() })
          .passthrough()
          .refine((v) => ["request"].every((k) => Object.hasOwn(v, k))),
      ]),
    )
    .refine(
      (v) =>
        [
          z
            .object({ request: z.unknown() })
            .passthrough()
            .refine((v) => ["request"].every((k) => Object.hasOwn(v, k))),
        ].filter((s) => s.safeParse(v).success).length === 1,
    ) as z.ZodType<PersonaStreamUIStreamClientEnvelope>;
export const PersonaStreamUIStreamActionResultSchema: z.ZodType<PersonaStreamUIStreamActionResult> =
  z
    .object({
      toast: z.string().max(2000).optional(),
      open_url: z.string().max(4096).optional(),
      push: z.lazy(() => PersonaStreamUIStreamPushSchema).optional(),
      pop: z.boolean().optional(),
      lines: z.lazy(() => PersonaStreamUIStreamFileLinesSchema).optional(),
    })
    .strict()
    .and(
      z.lazy(() => PersonaViewActionResultSchema),
    ) as z.ZodType<PersonaStreamUIStreamActionResult>;
export const PersonaStreamUIStreamPushSchema: z.ZodType<PersonaStreamUIStreamPush> = z
  .object({
    ui: z.string().max(64).optional(),
    state: z.string().max(16384).optional(),
    title: z.string().max(2000).optional(),
  })
  .strict()
  .and(z.lazy(() => PersonaViewPushSchema)) as z.ZodType<PersonaStreamUIStreamPush>;
export const PersonaStreamUIStreamFileLinesSchema: z.ZodType<PersonaStreamUIStreamFileLines> = z
  .object({
    path: z.string().min(1).max(4096),
    side: z.lazy(() => PersonaViewDiffSideSchema).optional(),
    start: z.number().int().min(1).max(9007199254740991),
    lines: z.array(z.string().max(20000)).max(20000),
    total: z.number().int().min(0).max(9007199254740991).optional(),
  })
  .strict()
  .and(z.lazy(() => PersonaViewFileLinesSchema)) as z.ZodType<PersonaStreamUIStreamFileLines>;
export const PersonaStreamUIStreamReceiptSchema: z.ZodType<PersonaStreamUIStreamReceipt> = z
  .object({
    session: z.string().min(1).max(128),
    epoch: z.string().min(1).max(128),
    event_id: z.string().min(1).max(128),
    version: z.number().int().min(1).max(9007199254740991),
    status: z.union([z.literal("accepted"), z.literal("ambiguous"), z.literal("rejected")]),
    result: z.lazy(() => PersonaStreamUIStreamActionResultSchema).optional(),
  })
  .strict() as z.ZodType<PersonaStreamUIStreamReceipt>;
export const PersonaStreamUIStreamFailureSchema: z.ZodType<PersonaStreamUIStreamFailure> = z
  .object({ code: z.string().min(1).max(128), message: z.string().max(4096) })
  .strict() as z.ZodType<PersonaStreamUIStreamFailure>;
export const PersonaStreamUIStreamSnapshotEnvelopeSchema: z.ZodType<PersonaStreamUIStreamSnapshotEnvelope> =
  z
    .object({
      type: z.literal("extension_ui_stream"),
      kind: z.literal("snapshot"),
      request_id: z.string().min(1).max(128).optional(),
      manager: z.string().min(1).max(128).optional(),
      snapshot: z.lazy(() => PersonaStreamUIStreamSnapshotSchema),
    })
    .strict() as z.ZodType<PersonaStreamUIStreamSnapshotEnvelope>;
export const PersonaStreamUIStreamDeltaEnvelopeSchema: z.ZodType<PersonaStreamUIStreamDeltaEnvelope> =
  z
    .object({
      type: z.literal("extension_ui_stream"),
      kind: z.literal("delta"),
      request_id: z.string().min(1).max(128).optional(),
      manager: z.string().min(1).max(128).optional(),
      delta: z.lazy(() => PersonaStreamUIStreamDeltaSchema),
    })
    .strict() as z.ZodType<PersonaStreamUIStreamDeltaEnvelope>;
export const PersonaStreamUIStreamReceiptEnvelopeSchema: z.ZodType<PersonaStreamUIStreamReceiptEnvelope> =
  z
    .object({
      type: z.literal("extension_ui_stream"),
      kind: z.literal("receipt"),
      request_id: z.string().min(1).max(128).optional(),
      manager: z.string().min(1).max(128).optional(),
      receipt: z.lazy(() => PersonaStreamUIStreamReceiptSchema),
    })
    .strict() as z.ZodType<PersonaStreamUIStreamReceiptEnvelope>;
export const PersonaStreamUIStreamErrorEnvelopeSchema: z.ZodType<PersonaStreamUIStreamErrorEnvelope> =
  z
    .object({
      type: z.literal("extension_ui_stream"),
      kind: z.literal("error"),
      request_id: z.string().min(1).max(128).optional(),
      manager: z.string().min(1).max(128).optional(),
      error: z.lazy(() => PersonaStreamUIStreamFailureSchema),
    })
    .strict() as z.ZodType<PersonaStreamUIStreamErrorEnvelope>;
export const PersonaStreamUIStreamClosedEnvelopeSchema: z.ZodType<PersonaStreamUIStreamClosedEnvelope> =
  z
    .object({
      type: z.literal("extension_ui_stream"),
      kind: z.literal("closed"),
      request_id: z.string().min(1).max(128).optional(),
      manager: z.string().min(1).max(128).optional(),
      session: z.string().min(1).max(128),
    })
    .strict() as z.ZodType<PersonaStreamUIStreamClosedEnvelope>;
export const PersonaStreamUIStreamServerEnvelopeSchema: z.ZodType<PersonaStreamUIStreamServerEnvelope> =
  z
    .union([
      z.lazy(() => PersonaStreamUIStreamSnapshotEnvelopeSchema),
      z.lazy(() => PersonaStreamUIStreamDeltaEnvelopeSchema),
      z.lazy(() => PersonaStreamUIStreamReceiptEnvelopeSchema),
      z.lazy(() => PersonaStreamUIStreamErrorEnvelopeSchema),
      z.lazy(() => PersonaStreamUIStreamClosedEnvelopeSchema),
      z.lazy(() => PersonaStreamUIStreamSuspendedEnvelopeSchema),
    ])
    .refine(
      (v) =>
        [
          z.lazy(() => PersonaStreamUIStreamSnapshotEnvelopeSchema),
          z.lazy(() => PersonaStreamUIStreamDeltaEnvelopeSchema),
          z.lazy(() => PersonaStreamUIStreamReceiptEnvelopeSchema),
          z.lazy(() => PersonaStreamUIStreamErrorEnvelopeSchema),
          z.lazy(() => PersonaStreamUIStreamClosedEnvelopeSchema),
          z.lazy(() => PersonaStreamUIStreamSuspendedEnvelopeSchema),
        ].filter((s) => s.safeParse(v).success).length === 1,
    ) as z.ZodType<PersonaStreamUIStreamServerEnvelope>;
export const PersonaStreamUIStreamSuspendedEnvelopeSchema: z.ZodType<PersonaStreamUIStreamSuspendedEnvelope> =
  z
    .object({
      type: z.literal("extension_ui_stream"),
      kind: z.literal("suspended"),
      request_id: z.string().min(1).max(128).optional(),
      manager: z.string().min(1).max(128).optional(),
      session: z.string().min(1).max(128),
    })
    .strict() as z.ZodType<PersonaStreamUIStreamSuspendedEnvelope>;
export const PersonaStreamUIPageSnapshotSchema: z.ZodType<PersonaStreamUIPageSnapshot> = z
  .object({
    generation: z.lazy(() => PersonaStreamUIStreamIDSchema),
    version: z.lazy(() => PersonaStreamUIStreamVersionSchema),
    rootKey: z.lazy(() => PersonaStreamUIStreamKeySchema),
    view: z.lazy(() => PersonaStreamUIStreamViewSchema),
  })
  .strict() as z.ZodType<PersonaStreamUIPageSnapshot>;
export const PersonaStreamSurfaceIDSchema: z.ZodType<PersonaStreamSurfaceID> = z
  .string()
  .min(1)
  .max(128) as z.ZodType<PersonaStreamSurfaceID>;
export const PersonaStreamSurfaceStreamSeqSchema: z.ZodType<PersonaStreamSurfaceStreamSeq> = z
  .number()
  .int()
  .min(1)
  .max(9007199254740991) as z.ZodType<PersonaStreamSurfaceStreamSeq>;
export const PersonaStreamSurfaceBeginFrameSchema: z.ZodType<PersonaStreamSurfaceBeginFrame> = z
  .object({
    op: z.literal("surface_begin"),
    protocol: z.literal(2),
    surface_id: z.lazy(() => PersonaStreamSurfaceIDSchema),
    seq: z.lazy(() => PersonaStreamSurfaceStreamSeqSchema),
    ui_version: z.number().int().min(14).max(14),
    title: z.string().max(2000).optional(),
    fallback: z.string().min(1).max(2000),
    display_mode: z.lazy(() => PersonaViewViewDisplayModeSchema).optional(),
    model: z.lazy(() => PersonaViewDataModelSchema).optional(),
  })
  .strict() as z.ZodType<PersonaStreamSurfaceBeginFrame>;
export const PersonaStreamSurfacePatchModelFrameSchema: z.ZodType<PersonaStreamSurfacePatchModelFrame> =
  z
    .object({
      op: z.literal("patch_model"),
      protocol: z.literal(2),
      surface_id: z.lazy(() => PersonaStreamSurfaceIDSchema),
      seq: z.lazy(() => PersonaStreamSurfaceStreamSeqSchema),
      patch: z.lazy(() => PersonaViewDataModelSchema),
    })
    .strict() as z.ZodType<PersonaStreamSurfacePatchModelFrame>;
export const PersonaStreamSurfacePatchSectionFrameSchema: z.ZodType<PersonaStreamSurfacePatchSectionFrame> =
  z
    .object({
      op: z.literal("patch_section"),
      protocol: z.literal(2),
      surface_id: z.lazy(() => PersonaStreamSurfaceIDSchema),
      seq: z.lazy(() => PersonaStreamSurfaceStreamSeqSchema),
      section_key: z.lazy(() => PersonaStreamUIStreamKeySchema),
      title: z.string().max(2000).optional(),
      footer: z.string().max(2000).optional(),
      before_section: z.lazy(() => PersonaStreamUIStreamKeySchema).optional(),
      remove: z.boolean().optional(),
    })
    .strict() as z.ZodType<PersonaStreamSurfacePatchSectionFrame>;
export const PersonaStreamSurfacePatchItemFrameSchema: z.ZodType<PersonaStreamSurfacePatchItemFrame> =
  z
    .object({
      op: z.literal("patch_item"),
      protocol: z.literal(2),
      surface_id: z.lazy(() => PersonaStreamSurfaceIDSchema),
      seq: z.lazy(() => PersonaStreamSurfaceStreamSeqSchema),
      section_key: z.lazy(() => PersonaStreamUIStreamKeySchema),
      item_key: z.lazy(() => PersonaStreamUIStreamKeySchema),
      before_item: z.lazy(() => PersonaStreamUIStreamKeySchema).optional(),
      item: z.lazy(() => PersonaViewComponentSchema).optional(),
      remove: z.boolean().optional(),
    })
    .strict() as z.ZodType<PersonaStreamSurfacePatchItemFrame>;
export const PersonaStreamSurfaceCommitFrameSchema: z.ZodType<PersonaStreamSurfaceCommitFrame> = z
  .object({
    op: z.literal("surface_commit"),
    protocol: z.literal(2),
    surface_id: z.lazy(() => PersonaStreamSurfaceIDSchema),
    seq: z.lazy(() => PersonaStreamSurfaceStreamSeqSchema),
    registered: z.boolean().optional(),
    view_key: z.string().max(512).optional(),
    version: z.lazy(() => PersonaStreamUIStreamVersionSchema).optional(),
  })
  .strict() as z.ZodType<PersonaStreamSurfaceCommitFrame>;
export const PersonaStreamSurfaceAbortFrameSchema: z.ZodType<PersonaStreamSurfaceAbortFrame> = z
  .object({
    op: z.literal("surface_abort"),
    protocol: z.literal(2),
    surface_id: z.lazy(() => PersonaStreamSurfaceIDSchema),
    seq: z.lazy(() => PersonaStreamSurfaceStreamSeqSchema),
    reason: z.string().max(2000).optional(),
    fallback: z.string().max(2000).optional(),
  })
  .strict() as z.ZodType<PersonaStreamSurfaceAbortFrame>;
export const PersonaStreamSurfaceStreamFrameSchema: z.ZodType<PersonaStreamSurfaceStreamFrame> = z
  .union([
    z.lazy(() => PersonaStreamSurfaceBeginFrameSchema),
    z.lazy(() => PersonaStreamSurfacePatchModelFrameSchema),
    z.lazy(() => PersonaStreamSurfacePatchSectionFrameSchema),
    z.lazy(() => PersonaStreamSurfacePatchItemFrameSchema),
    z.lazy(() => PersonaStreamSurfaceCommitFrameSchema),
    z.lazy(() => PersonaStreamSurfaceAbortFrameSchema),
  ])
  .refine(
    (v) =>
      [
        z.lazy(() => PersonaStreamSurfaceBeginFrameSchema),
        z.lazy(() => PersonaStreamSurfacePatchModelFrameSchema),
        z.lazy(() => PersonaStreamSurfacePatchSectionFrameSchema),
        z.lazy(() => PersonaStreamSurfacePatchItemFrameSchema),
        z.lazy(() => PersonaStreamSurfaceCommitFrameSchema),
        z.lazy(() => PersonaStreamSurfaceAbortFrameSchema),
      ].filter((s) => s.safeParse(v).success).length === 1,
  ) as z.ZodType<PersonaStreamSurfaceStreamFrame>;
export const PersonaStreamSurfaceStreamEnvelopeTypeSchema: z.ZodType<PersonaStreamSurfaceStreamEnvelopeType> =
  z.union([
    z.literal("assistant_surface_stream"),
  ]) as z.ZodType<PersonaStreamSurfaceStreamEnvelopeType>;
export const PersonaStreamSurfaceStreamEnvelopeSchema: z.ZodType<PersonaStreamSurfaceStreamEnvelope> =
  z
    .object({
      type: z.lazy(() => PersonaStreamSurfaceStreamEnvelopeTypeSchema),
      conversation: z.string().min(1).max(256),
      surface_id: z.lazy(() => PersonaStreamSurfaceIDSchema),
      readonly: z.boolean(),
      frame: z.lazy(() => PersonaStreamSurfaceStreamFrameSchema).optional(),
    })
    .strict()
    .and(
      z.union([
        z
          .object({ frame: z.unknown() })
          .passthrough()
          .refine((v) => ["frame"].every((k) => Object.hasOwn(v, k))),
      ]),
    )
    .refine(
      (v) =>
        [
          z
            .object({ frame: z.unknown() })
            .passthrough()
            .refine((v) => ["frame"].every((k) => Object.hasOwn(v, k))),
        ].filter((s) => s.safeParse(v).success).length === 1,
    ) as z.ZodType<PersonaStreamSurfaceStreamEnvelope>;
export const PersonaOffloadOffloadStateSchema: z.ZodType<PersonaOffloadOffloadState> = z.union([
  z.literal("ready"),
  z.literal("needs_install"),
  z.literal("needs_setup"),
  z.literal("unavailable"),
]) as z.ZodType<PersonaOffloadOffloadState>;
export const PersonaOffloadOffloadItemKindSchema: z.ZodType<PersonaOffloadOffloadItemKind> =
  z.union([
    z.literal("file"),
    z.literal("dir"),
    z.literal("app"),
    z.literal("app_data"),
    z.literal("bundle"),
    z.literal("session"),
    z.literal("other"),
  ]) as z.ZodType<PersonaOffloadOffloadItemKind>;
export const PersonaOffloadOffloadActionSchema: z.ZodType<PersonaOffloadOffloadAction> = z.union([
  z.literal("offload"),
  z.literal("restore"),
]) as z.ZodType<PersonaOffloadOffloadAction>;
export const PersonaOffloadOffloadRunStatusSchema: z.ZodType<PersonaOffloadOffloadRunStatus> =
  z.union([
    z.literal("started"),
    z.literal("needs_install"),
    z.literal("refused"),
    z.literal("ok"),
  ]) as z.ZodType<PersonaOffloadOffloadRunStatus>;
export const PersonaOffloadOffloadJobStateSchema: z.ZodType<PersonaOffloadOffloadJobState> =
  z.union([
    z.literal("running"),
    z.literal("done"),
    z.literal("failed"),
    z.literal("canceled"),
  ]) as z.ZodType<PersonaOffloadOffloadJobState>;
export const PersonaOffloadOffloadPhaseSchema: z.ZodType<PersonaOffloadOffloadPhase> = z.union([
  z.literal("install"),
  z.literal("check"),
  z.literal("upload"),
  z.literal("verify"),
  z.literal("cleanup"),
  z.literal("download"),
]) as z.ZodType<PersonaOffloadOffloadPhase>;
export const PersonaOffloadOffloadJobItemStatusSchema: z.ZodType<PersonaOffloadOffloadJobItemStatus> =
  z.union([
    z.literal("pending"),
    z.literal("running"),
    z.literal("done"),
    z.literal("failed"),
    z.literal("skipped"),
  ]) as z.ZodType<PersonaOffloadOffloadJobItemStatus>;
export const PersonaOffloadOffloadToolSchema: z.ZodType<PersonaOffloadOffloadTool> = z
  .object({
    name: z.string().min(1).max(80),
    title: z.string().max(80).optional(),
    version: z.string().max(40).optional(),
    installed: z.boolean(),
    source: z.string().max(300).optional(),
    detail: z.string().max(300).optional(),
  })
  .strict() as z.ZodType<PersonaOffloadOffloadTool>;
export const PersonaOffloadOffloadItemSchema: z.ZodType<PersonaOffloadOffloadItem> = z
  .object({
    id: z.string().min(1).max(200),
    name: z.string().min(1).max(200),
    kind: z.lazy(() => PersonaOffloadOffloadItemKindSchema),
    bytes: z.number().int().min(0),
    stored_bytes: z.number().int().min(0).optional(),
    origin_path: z.string().max(4096).optional(),
    stub_path: z.string().max(4096).optional(),
    local_bytes: z.number().int().min(0).optional(),
    offloaded_at: z.number().int().min(0).optional(),
    used_at: z.number().int().min(0).optional(),
    group: z.string().max(200).optional(),
    restorable: z.boolean(),
  })
  .strict() as z.ZodType<PersonaOffloadOffloadItem>;
export const PersonaOffloadOffloadMoreSchema: z.ZodType<PersonaOffloadOffloadMore> = z
  .object({ count: z.number().int().min(0), bytes: z.number().int().min(0) })
  .strict() as z.ZodType<PersonaOffloadOffloadMore>;
export const PersonaOffloadOffloadInventoryParamsSchema: z.ZodType<PersonaOffloadOffloadInventoryParams> =
  z
    .object({
      contribution: z.lazy(() => PersonaManifestIDSchema),
      locale: z.string(),
      machine: z.lazy(() => PersonaProtocolUIMachineSchema),
      refresh: z.boolean().optional(),
    })
    .passthrough() as z.ZodType<PersonaOffloadOffloadInventoryParams>;
export const PersonaOffloadOffloadInventorySchema: z.ZodType<PersonaOffloadOffloadInventory> = z
  .object({
    state: z.lazy(() => PersonaOffloadOffloadStateSchema),
    detail: z.string().max(300).optional(),
    tool: z.lazy(() => PersonaOffloadOffloadToolSchema).optional(),
    at: z.number().int().min(0),
    total_bytes: z.number().int().min(0),
    stored_bytes: z.number().int().min(0).optional(),
    partial: z.boolean().optional(),
    items: z
      .array(z.lazy(() => PersonaOffloadOffloadItemSchema))
      .max(500)
      .optional(),
    more: z.lazy(() => PersonaOffloadOffloadMoreSchema).optional(),
  })
  .strict() as z.ZodType<PersonaOffloadOffloadInventory>;
export const PersonaOffloadOffloadRunParamsSchema: z.ZodType<PersonaOffloadOffloadRunParams> = z
  .object({
    contribution: z.lazy(() => PersonaManifestIDSchema),
    locale: z.string(),
    machine: z.lazy(() => PersonaProtocolUIMachineSchema),
    action: z.lazy(() => PersonaOffloadOffloadActionSchema),
    paths: z.array(z.string().min(1).max(4096)).max(50).optional(),
    items: z.array(z.string().min(1).max(200)).max(50).optional(),
    dry_run: z.boolean().optional(),
    install: z.boolean().optional(),
    request_id: z.string().min(1).max(64),
  })
  .passthrough() as z.ZodType<PersonaOffloadOffloadRunParams>;
export const PersonaOffloadOffloadRunItemSchema: z.ZodType<PersonaOffloadOffloadRunItem> = z
  .object({
    path: z.string().max(4096).optional(),
    id: z.string().max(200).optional(),
    ok: z.boolean().optional(),
    reason: z.string().max(300).optional(),
    refusal: z.string().regex(new RegExp("^[a-z_]{1,40}$")).optional(),
    bytes: z.number().int().min(0).optional(),
  })
  .strict() as z.ZodType<PersonaOffloadOffloadRunItem>;
export const PersonaOffloadOffloadRunResultSchema: z.ZodType<PersonaOffloadOffloadRunResult> = z
  .object({
    status: z.lazy(() => PersonaOffloadOffloadRunStatusSchema),
    job: z.string().min(1).max(128).optional(),
    tool: z.lazy(() => PersonaOffloadOffloadToolSchema).optional(),
    items: z
      .array(z.lazy(() => PersonaOffloadOffloadRunItemSchema))
      .max(50)
      .optional(),
  })
  .strict() as z.ZodType<PersonaOffloadOffloadRunResult>;
export const PersonaOffloadOffloadJobParamsSchema: z.ZodType<PersonaOffloadOffloadJobParams> = z
  .object({
    contribution: z.lazy(() => PersonaManifestIDSchema),
    locale: z.string(),
    machine: z.lazy(() => PersonaProtocolUIMachineSchema),
    job: z.string().min(1).max(128),
  })
  .passthrough() as z.ZodType<PersonaOffloadOffloadJobParams>;
export const PersonaOffloadOffloadJobItemSchema: z.ZodType<PersonaOffloadOffloadJobItem> = z
  .object({
    path: z.string().max(4096).optional(),
    id: z.string().max(200).optional(),
    status: z.lazy(() => PersonaOffloadOffloadJobItemStatusSchema),
    error: z.string().max(300).optional(),
    bytes: z.number().int().min(0).optional(),
  })
  .strict() as z.ZodType<PersonaOffloadOffloadJobItem>;
export const PersonaOffloadOffloadJobSchema: z.ZodType<PersonaOffloadOffloadJob> = z
  .object({
    state: z.lazy(() => PersonaOffloadOffloadJobStateSchema),
    phase: z.lazy(() => PersonaOffloadOffloadPhaseSchema).optional(),
    done_bytes: z.number().int().min(0),
    total_bytes: z.number().int().min(0),
    freed_bytes: z.number().int().min(0).optional(),
    error: z.string().max(300).optional(),
    items: z
      .array(z.lazy(() => PersonaOffloadOffloadJobItemSchema))
      .max(50)
      .optional(),
  })
  .strict() as z.ZodType<PersonaOffloadOffloadJob>;
export const PersonaOffloadOffloadProviderSchema: z.ZodType<PersonaOffloadOffloadProvider> = z
  .object({
    extension: z.string(),
    id: z.string(),
    name: z.string(),
    kinds: z.array(z.lazy(() => PersonaManifestDiskOffloadKindSchema)),
    restore: z.boolean(),
  })
  .strict() as z.ZodType<PersonaOffloadOffloadProvider>;
export const PersonaOffloadOffloadProvidersSchema: z.ZodType<PersonaOffloadOffloadProviders> = z
  .object({ providers: z.array(z.lazy(() => PersonaOffloadOffloadProviderSchema)) })
  .strict() as z.ZodType<PersonaOffloadOffloadProviders>;
export const PersonaOffloadOffloadRunRequestSchema: z.ZodType<PersonaOffloadOffloadRunRequest> = z
  .object({
    machine: z.string().min(1),
    action: z.lazy(() => PersonaOffloadOffloadActionSchema),
    paths: z.array(z.string().min(1).max(4096)).max(50).optional(),
    items: z.array(z.string().min(1).max(200)).max(50).optional(),
    dry_run: z.boolean().optional(),
    confirm: z.boolean().optional(),
    install: z.boolean().optional(),
  })
  .strict() as z.ZodType<PersonaOffloadOffloadRunRequest>;
export const PersonaOffloadOffloadStartedSchema: z.ZodType<PersonaOffloadOffloadStarted> = z
  .object({ job: z.string().min(1) })
  .strict() as z.ZodType<PersonaOffloadOffloadStarted>;
export const PersonaOffloadOffloadErrorSchema: z.ZodType<PersonaOffloadOffloadError> = z
  .object({
    error: z.string(),
    code: z.string(),
    tool: z.lazy(() => PersonaOffloadOffloadToolSchema).optional(),
    detail: z.string().max(300).optional(),
    items: z.array(z.lazy(() => PersonaOffloadOffloadRunItemSchema)).optional(),
  })
  .strict() as z.ZodType<PersonaOffloadOffloadError>;
export const PersonaCloudCloudAccountIDSchema: z.ZodType<PersonaCloudCloudAccountID> = z
  .string()
  .min(1)
  .max(128) as z.ZodType<PersonaCloudCloudAccountID>;
export const PersonaCloudCloudInstanceIDSchema: z.ZodType<PersonaCloudCloudInstanceID> = z
  .string()
  .min(1)
  .max(256) as z.ZodType<PersonaCloudCloudInstanceID>;
export const PersonaCloudCloudSnapshotIDSchema: z.ZodType<PersonaCloudCloudSnapshotID> = z
  .string()
  .min(1)
  .max(256) as z.ZodType<PersonaCloudCloudSnapshotID>;
export const PersonaCloudCloudRequestIDSchema: z.ZodType<PersonaCloudCloudRequestID> = z
  .string()
  .min(1)
  .max(64) as z.ZodType<PersonaCloudCloudRequestID>;
export const PersonaCloudCloudMachineIDSchema: z.ZodType<PersonaCloudCloudMachineID> =
  z.string() as z.ZodType<PersonaCloudCloudMachineID>;
export const PersonaCloudCloudProviderIDSchema: z.ZodType<PersonaCloudCloudProviderID> =
  z.string() as z.ZodType<PersonaCloudCloudProviderID>;
export const PersonaCloudCloudCustomActionIDSchema: z.ZodType<PersonaCloudCloudCustomActionID> = z
  .string()
  .max(32) as z.ZodType<PersonaCloudCloudCustomActionID>;
export const PersonaCloudCloudMessageSchema: z.ZodType<PersonaCloudCloudMessage> =
  z.string() as z.ZodType<PersonaCloudCloudMessage>;
export const PersonaCloudCloudErrorCodeSchema: z.ZodType<PersonaCloudCloudErrorCode> = z.union([
  z.literal("not_found"),
  z.literal("not_signed_in"),
  z.literal("unsupported"),
  z.literal("invalid_state"),
  z.literal("rate_limited"),
  z.literal("capacity"),
  z.literal("refused"),
  z.literal("failed"),
]) as z.ZodType<PersonaCloudCloudErrorCode>;
export const PersonaCloudCloudInstanceStateSchema: z.ZodType<PersonaCloudCloudInstanceState> =
  z.union([
    z.literal("running"),
    z.literal("stopped"),
    z.literal("starting"),
    z.literal("stopping"),
    z.literal("rebooting"),
    z.literal("preempted"),
    z.literal("terminated"),
    z.literal("unknown"),
  ]) as z.ZodType<PersonaCloudCloudInstanceState>;
export const PersonaCloudCloudActionKindSchema: z.ZodType<PersonaCloudCloudActionKind> = z.union([
  z.literal("start"),
  z.literal("stop"),
  z.literal("reboot"),
  z.literal("hard_reset"),
  z.literal("force_stop"),
  z.literal("sync_ip"),
  z.literal("snapshot_list"),
  z.literal("snapshot_create"),
  z.literal("console"),
  z.literal("custom"),
]) as z.ZodType<PersonaCloudCloudActionKind>;
export const PersonaCloudCloudActionStatusSchema: z.ZodType<PersonaCloudCloudActionStatus> =
  z.union([
    z.literal("done"),
    z.literal("accepted"),
    z.literal("refused"),
  ]) as z.ZodType<PersonaCloudCloudActionStatus>;
export const PersonaCloudCloudSnapshotStateSchema: z.ZodType<PersonaCloudCloudSnapshotState> =
  z.union([
    z.literal("creating"),
    z.literal("ready"),
    z.literal("failed"),
    z.literal("deleting"),
  ]) as z.ZodType<PersonaCloudCloudSnapshotState>;
export const PersonaCloudCloudInstanceRefSchema: z.ZodType<PersonaCloudCloudInstanceRef> = z
  .object({
    account: z.lazy(() => PersonaCloudCloudAccountIDSchema),
    id: z.lazy(() => PersonaCloudCloudInstanceIDSchema),
  })
  .strict() as z.ZodType<PersonaCloudCloudInstanceRef>;
export const PersonaCloudCloudSpecSchema: z.ZodType<PersonaCloudCloudSpec> = z
  .object({
    size: z.string().max(80).optional(),
    cpu: z.number().min(0).max(4096).optional(),
    memory_mb: z.number().int().min(0).optional(),
    disk_gb: z.number().int().min(0).optional(),
    arch: z.string().max(20).optional(),
    os: z.string().max(80).optional(),
  })
  .strict() as z.ZodType<PersonaCloudCloudSpec>;
export const PersonaCloudCloudLifecycleSchema: z.ZodType<PersonaCloudCloudLifecycle> = z
  .object({
    spot: z.boolean().optional(),
    expires_at: z.string().optional(),
    renews_at: z.string().optional(),
    keepalive_at: z.string().optional(),
    auto_renew: z.boolean().optional(),
  })
  .strict() as z.ZodType<PersonaCloudCloudLifecycle>;
export const PersonaCloudCloudInstanceSchema: z.ZodType<PersonaCloudCloudInstance> = z
  .object({
    account: z.lazy(() => PersonaCloudCloudAccountIDSchema),
    id: z.lazy(() => PersonaCloudCloudInstanceIDSchema),
    display_name: z.string().max(200).optional(),
    state: z.lazy(() => PersonaCloudCloudInstanceStateSchema),
    state_detail: z.string().max(300).optional(),
    region: z.string().max(80).optional(),
    zone: z.string().max(80).optional(),
    public_ips: z.array(z.string().min(2).max(45)).max(16).optional(),
    private_ips: z.array(z.string().min(2).max(45)).max(16).optional(),
    spec: z.lazy(() => PersonaCloudCloudSpecSchema).optional(),
    lifecycle: z.lazy(() => PersonaCloudCloudLifecycleSchema).optional(),
    console_url: z.string().max(2048).optional(),
    actions: z
      .array(z.lazy(() => PersonaCloudCloudActionKindSchema))
      .max(9)
      .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length)
      .optional(),
    custom_actions: z
      .array(z.lazy(() => PersonaCloudCloudCustomActionIDSchema))
      .max(8)
      .refine((v) => new Set(v.map((x) => JSON.stringify(x))).size === v.length)
      .optional(),
    observed_at: z.string().optional(),
  })
  .strict() as z.ZodType<PersonaCloudCloudInstance>;
export const PersonaCloudCloudInstancesParamsSchema: z.ZodType<PersonaCloudCloudInstancesParams> = z
  .object({
    contribution: z.lazy(() => PersonaManifestIDSchema),
    locale: z.string(),
    refresh: z.boolean().optional(),
  })
  .passthrough() as z.ZodType<PersonaCloudCloudInstancesParams>;
export const PersonaCloudCloudInstanceListSchema: z.ZodType<PersonaCloudCloudInstanceList> = z
  .object({
    instances: z
      .array(z.lazy(() => PersonaCloudCloudInstanceSchema))
      .max(500)
      .optional(),
    partial: z.boolean().optional(),
    detail: z.string().max(300).optional(),
  })
  .strict() as z.ZodType<PersonaCloudCloudInstanceList>;
export const PersonaCloudCloudInstanceParamsSchema: z.ZodType<PersonaCloudCloudInstanceParams> = z
  .object({
    contribution: z.lazy(() => PersonaManifestIDSchema),
    locale: z.string(),
    instance: z.lazy(() => PersonaCloudCloudInstanceRefSchema),
    refresh: z.boolean().optional(),
  })
  .passthrough() as z.ZodType<PersonaCloudCloudInstanceParams>;
export const PersonaCloudCloudActionParamsSchema: z.ZodType<PersonaCloudCloudActionParams> = z
  .object({
    contribution: z.lazy(() => PersonaManifestIDSchema),
    locale: z.string(),
    instance: z.lazy(() => PersonaCloudCloudInstanceRefSchema),
    action: z.lazy(() => PersonaCloudCloudActionKindSchema),
    custom: z.lazy(() => PersonaCloudCloudCustomActionIDSchema).optional(),
    name: z.string().max(80).optional(),
    request_id: z.lazy(() => PersonaCloudCloudRequestIDSchema),
  })
  .passthrough() as z.ZodType<PersonaCloudCloudActionParams>;
export const PersonaCloudCloudSnapshotSchema: z.ZodType<PersonaCloudCloudSnapshot> = z
  .object({
    id: z.lazy(() => PersonaCloudCloudSnapshotIDSchema),
    name: z.string().max(200).optional(),
    state: z.lazy(() => PersonaCloudCloudSnapshotStateSchema),
    created_at: z.string().optional(),
    size_gb: z.number().min(0).optional(),
  })
  .strict() as z.ZodType<PersonaCloudCloudSnapshot>;
export const PersonaCloudCloudActionResultSchema: z.ZodType<PersonaCloudCloudActionResult> = z
  .object({
    status: z.lazy(() => PersonaCloudCloudActionStatusSchema),
    instance: z.lazy(() => PersonaCloudCloudInstanceSchema).optional(),
    snapshot: z.lazy(() => PersonaCloudCloudSnapshotSchema).optional(),
    url: z.string().max(4096).optional(),
    expires_at: z.string().optional(),
    message: z.string().max(300).optional(),
  })
  .strict() as z.ZodType<PersonaCloudCloudActionResult>;
export const PersonaCloudCloudSnapshotsParamsSchema: z.ZodType<PersonaCloudCloudSnapshotsParams> = z
  .object({
    contribution: z.lazy(() => PersonaManifestIDSchema),
    locale: z.string(),
    instance: z.lazy(() => PersonaCloudCloudInstanceRefSchema),
  })
  .passthrough() as z.ZodType<PersonaCloudCloudSnapshotsParams>;
export const PersonaCloudCloudSnapshotListSchema: z.ZodType<PersonaCloudCloudSnapshotList> = z
  .object({
    snapshots: z
      .array(z.lazy(() => PersonaCloudCloudSnapshotSchema))
      .max(200)
      .optional(),
  })
  .strict() as z.ZodType<PersonaCloudCloudSnapshotList>;
export const PersonaCloudCloudProviderSchema: z.ZodType<PersonaCloudCloudProvider> = z
  .object({
    extension: z.string(),
    id: z.lazy(() => PersonaCloudCloudProviderIDSchema),
    name: z.string(),
    vendor: z.string(),
  })
  .strict() as z.ZodType<PersonaCloudCloudProvider>;
export const PersonaCloudCloudProvidersSchema: z.ZodType<PersonaCloudCloudProviders> = z
  .object({ providers: z.array(z.lazy(() => PersonaCloudCloudProviderSchema)) })
  .strict() as z.ZodType<PersonaCloudCloudProviders>;
export const PersonaCloudCloudHostActionSchema: z.ZodType<PersonaCloudCloudHostAction> = z
  .object({
    action: z.lazy(() => PersonaCloudCloudActionKindSchema),
    id: z.lazy(() => PersonaCloudCloudCustomActionIDSchema).optional(),
    title: z.string().optional(),
    safety: z.lazy(() => PersonaManifestCloudSafetySchema),
    confirm_text: z.string().optional(),
  })
  .strict() as z.ZodType<PersonaCloudCloudHostAction>;
export const PersonaCloudCloudHostSchema: z.ZodType<PersonaCloudCloudHost> = z
  .object({
    extension: z.string(),
    provider: z.lazy(() => PersonaCloudCloudProviderIDSchema),
    provider_name: z.string(),
    vendor: z.string(),
    instance: z.lazy(() => PersonaCloudCloudInstanceSchema),
    actions: z.array(z.lazy(() => PersonaCloudCloudHostActionSchema)),
    machine_id: z.lazy(() => PersonaCloudCloudMachineIDSchema).optional(),
  })
  .strict() as z.ZodType<PersonaCloudCloudHost>;
export const PersonaCloudCloudProviderProblemSchema: z.ZodType<PersonaCloudCloudProviderProblem> = z
  .object({
    extension: z.string(),
    provider: z.lazy(() => PersonaCloudCloudProviderIDSchema),
    provider_name: z.string(),
    code: z.string(),
    error: z.lazy(() => PersonaCloudCloudMessageSchema),
  })
  .strict() as z.ZodType<PersonaCloudCloudProviderProblem>;
export const PersonaCloudCloudHostsSchema: z.ZodType<PersonaCloudCloudHosts> = z
  .object({
    hosts: z.array(z.lazy(() => PersonaCloudCloudHostSchema)),
    problems: z.array(z.lazy(() => PersonaCloudCloudProviderProblemSchema)),
    partial: z.boolean().optional(),
  })
  .strict() as z.ZodType<PersonaCloudCloudHosts>;
export const PersonaCloudCloudBindingSchema: z.ZodType<PersonaCloudCloudBinding> = z
  .object({
    machine_id: z.lazy(() => PersonaCloudCloudMachineIDSchema),
    extension: z.string(),
    provider: z.lazy(() => PersonaCloudCloudProviderIDSchema),
    account: z.lazy(() => PersonaCloudCloudAccountIDSchema),
    instance: z.lazy(() => PersonaCloudCloudInstanceIDSchema),
    bound_at: z.string(),
    provider_name: z.string().optional(),
    vendor: z.string().optional(),
    display_name: z.string().optional(),
    state: z.lazy(() => PersonaCloudCloudInstanceStateSchema).optional(),
    public_ip: z.string().optional(),
    seen_at: z.string().optional(),
  })
  .strict() as z.ZodType<PersonaCloudCloudBinding>;
export const PersonaCloudCloudBindingsSchema: z.ZodType<PersonaCloudCloudBindings> = z
  .object({ bindings: z.array(z.lazy(() => PersonaCloudCloudBindingSchema)) })
  .strict() as z.ZodType<PersonaCloudCloudBindings>;
export const PersonaCloudCloudBindRequestSchema: z.ZodType<PersonaCloudCloudBindRequest> = z
  .object({
    extension: z.string().min(1),
    provider: z.lazy(() => PersonaCloudCloudProviderIDSchema),
    account: z.lazy(() => PersonaCloudCloudAccountIDSchema),
    instance: z.lazy(() => PersonaCloudCloudInstanceIDSchema),
  })
  .strict() as z.ZodType<PersonaCloudCloudBindRequest>;
export const PersonaCloudCloudRecoveryPhaseSchema: z.ZodType<PersonaCloudCloudRecoveryPhase> =
  z.union([
    z.literal("starting"),
    z.literal("reconnecting"),
    z.literal("done"),
    z.literal("failed"),
  ]) as z.ZodType<PersonaCloudCloudRecoveryPhase>;
export const PersonaCloudCloudRecoverySchema: z.ZodType<PersonaCloudCloudRecovery> = z
  .object({
    phase: z.lazy(() => PersonaCloudCloudRecoveryPhaseSchema),
    started_at: z.string(),
    error: z.lazy(() => PersonaCloudCloudMessageSchema).optional(),
    ip_changed: z.boolean().optional(),
  })
  .strict() as z.ZodType<PersonaCloudCloudRecovery>;
export const PersonaCloudCloudMachineSchema: z.ZodType<PersonaCloudCloudMachine> = z
  .object({
    bound: z.boolean(),
    binding: z.lazy(() => PersonaCloudCloudBindingSchema).optional(),
    host: z.lazy(() => PersonaCloudCloudHostSchema).optional(),
    problem: z.lazy(() => PersonaCloudCloudProviderProblemSchema).optional(),
    recovery: z.lazy(() => PersonaCloudCloudRecoverySchema).optional(),
  })
  .strict() as z.ZodType<PersonaCloudCloudMachine>;
export const PersonaCloudCloudActionRequestSchema: z.ZodType<PersonaCloudCloudActionRequest> = z
  .object({
    action: z.lazy(() => PersonaCloudCloudActionKindSchema),
    id: z.lazy(() => PersonaCloudCloudCustomActionIDSchema).optional(),
    confirm: z.boolean().optional(),
    acknowledge: z.string().max(256).optional(),
    name: z.string().max(80).optional(),
    reconnect: z.boolean().optional(),
  })
  .strict() as z.ZodType<PersonaCloudCloudActionRequest>;
export const PersonaCloudCloudActionOutcomeSchema: z.ZodType<PersonaCloudCloudActionOutcome> = z
  .object({
    status: z.lazy(() => PersonaCloudCloudActionStatusSchema),
    host: z.lazy(() => PersonaCloudCloudHostSchema).optional(),
    snapshot: z.lazy(() => PersonaCloudCloudSnapshotSchema).optional(),
    url: z.string().optional(),
    expires_at: z.string().optional(),
    message: z.string().optional(),
    recovery: z.lazy(() => PersonaCloudCloudRecoverySchema).optional(),
  })
  .strict() as z.ZodType<PersonaCloudCloudActionOutcome>;
export const PersonaCloudCloudSnapshotsSchema: z.ZodType<PersonaCloudCloudSnapshots> = z
  .object({ snapshots: z.array(z.lazy(() => PersonaCloudCloudSnapshotSchema)) })
  .strict() as z.ZodType<PersonaCloudCloudSnapshots>;
export const PersonaCloudCloudAuditEntrySchema: z.ZodType<PersonaCloudCloudAuditEntry> = z
  .object({
    at: z.string(),
    extension: z.string(),
    event: z.string(),
    actor: z.string(),
    machine_id: z.lazy(() => PersonaCloudCloudMachineIDSchema).optional(),
    provider: z.lazy(() => PersonaCloudCloudProviderIDSchema).optional(),
    instance: z.lazy(() => PersonaCloudCloudInstanceIDSchema).optional(),
    action: z.string().optional(),
    safety: z.string().optional(),
    outcome: z.string().optional(),
  })
  .strict() as z.ZodType<PersonaCloudCloudAuditEntry>;
export const PersonaCloudCloudAuditSchema: z.ZodType<PersonaCloudCloudAudit> = z
  .object({ audit: z.array(z.lazy(() => PersonaCloudCloudAuditEntrySchema)) })
  .strict() as z.ZodType<PersonaCloudCloudAudit>;
export const PersonaCloudCloudErrorSchema: z.ZodType<PersonaCloudCloudError> = z
  .object({
    error: z.lazy(() => PersonaCloudCloudMessageSchema),
    code: z.string(),
    safety: z.lazy(() => PersonaManifestCloudSafetySchema).optional(),
    detail: z.string().max(300).optional(),
    machine_id: z.lazy(() => PersonaCloudCloudMachineIDSchema).optional(),
  })
  .strict() as z.ZodType<PersonaCloudCloudError>;
export const PersonaCode_intelligenceCodeIntelMachineIDSchema: z.ZodType<PersonaCode_intelligenceCodeIntelMachineID> =
  z.string().min(1).max(200) as z.ZodType<PersonaCode_intelligenceCodeIntelMachineID>;
export const PersonaCode_intelligenceCodeIntelSymbolKindSchema: z.ZodType<PersonaCode_intelligenceCodeIntelSymbolKind> =
  z.string().max(40) as z.ZodType<PersonaCode_intelligenceCodeIntelSymbolKind>;
export const PersonaCode_intelligenceCodeIntelLanguageStatusSchema: z.ZodType<PersonaCode_intelligenceCodeIntelLanguageStatus> =
  z.union([
    z.literal("ok"),
    z.literal("missing"),
    z.literal("disabled"),
  ]) as z.ZodType<PersonaCode_intelligenceCodeIntelLanguageStatus>;
export const PersonaCode_intelligenceCodeIntelErrorCodeSchema: z.ZodType<PersonaCode_intelligenceCodeIntelErrorCode> =
  z.union([
    z.literal("invalid"),
    z.literal("not_found"),
    z.literal("forbidden"),
    z.literal("unsupported"),
    z.literal("stale"),
    z.literal("machine_offline"),
    z.literal("unavailable"),
  ]) as z.ZodType<PersonaCode_intelligenceCodeIntelErrorCode>;
export const PersonaCode_intelligenceCodeIntelStaleDataSchema: z.ZodType<PersonaCode_intelligenceCodeIntelStaleData> =
  z
    .object({ revision: z.string().min(1).max(64) })
    .strict() as z.ZodType<PersonaCode_intelligenceCodeIntelStaleData>;
export const PersonaCode_intelligenceCodeIntelLanguageSchema: z.ZodType<PersonaCode_intelligenceCodeIntelLanguage> =
  z
    .object({
      lang: z.string().min(1).max(32),
      status: z.lazy(() => PersonaCode_intelligenceCodeIntelLanguageStatusSchema),
      binary: z.string().max(200).optional(),
    })
    .strict() as z.ZodType<PersonaCode_intelligenceCodeIntelLanguage>;
export const PersonaCode_intelligenceCodeIntelStatusParamsSchema: z.ZodType<PersonaCode_intelligenceCodeIntelStatusParams> =
  z
    .object({
      contribution: z.lazy(() => PersonaManifestCodeIntelligenceContributionIDSchema),
      machine: z.lazy(() => PersonaCode_intelligenceCodeIntelMachineIDSchema),
      ui_lang: z.string().max(35).optional(),
    })
    .strict() as z.ZodType<PersonaCode_intelligenceCodeIntelStatusParams>;
export const PersonaCode_intelligenceCodeIntelStatusResultSchema: z.ZodType<PersonaCode_intelligenceCodeIntelStatusResult> =
  z
    .object({
      available: z.boolean(),
      languages: z
        .array(z.lazy(() => PersonaCode_intelligenceCodeIntelLanguageSchema))
        .max(64)
        .optional(),
      roots: z.array(z.string().max(4096)).max(200).optional(),
    })
    .strict() as z.ZodType<PersonaCode_intelligenceCodeIntelStatusResult>;
export const PersonaCode_intelligenceCodeIntelPositionParamsSchema: z.ZodType<PersonaCode_intelligenceCodeIntelPositionParams> =
  z
    .object({
      contribution: z.lazy(() => PersonaManifestCodeIntelligenceContributionIDSchema),
      machine: z.lazy(() => PersonaCode_intelligenceCodeIntelMachineIDSchema),
      path: z.string().min(1).max(4096),
      repo: z.string().max(4096).optional(),
      line: z.number().int().min(1),
      col: z.number().int().min(1),
      revision: z.string().max(64).optional(),
      ui_lang: z.string().max(35).optional(),
    })
    .strict() as z.ZodType<PersonaCode_intelligenceCodeIntelPositionParams>;
export const PersonaCode_intelligenceCodeIntelFileParamsSchema: z.ZodType<PersonaCode_intelligenceCodeIntelFileParams> =
  z
    .object({
      contribution: z.lazy(() => PersonaManifestCodeIntelligenceContributionIDSchema),
      machine: z.lazy(() => PersonaCode_intelligenceCodeIntelMachineIDSchema),
      path: z.string().min(1).max(4096),
      repo: z.string().max(4096).optional(),
      revision: z.string().max(64).optional(),
      ui_lang: z.string().max(35).optional(),
    })
    .strict() as z.ZodType<PersonaCode_intelligenceCodeIntelFileParams>;
export const PersonaCode_intelligenceCodeIntelLocationSchema: z.ZodType<PersonaCode_intelligenceCodeIntelLocation> =
  z
    .object({
      path: z.string().min(1).max(4096),
      repo: z.string().max(4096).optional(),
      rel: z.string().max(4096).optional(),
      line: z.number().int().min(1),
      col: z.number().int().min(1),
      preview: z.string().max(300).optional(),
    })
    .strict() as z.ZodType<PersonaCode_intelligenceCodeIntelLocation>;
export const PersonaCode_intelligenceCodeIntelLocationsResultSchema: z.ZodType<PersonaCode_intelligenceCodeIntelLocationsResult> =
  z
    .object({
      locations: z.array(z.lazy(() => PersonaCode_intelligenceCodeIntelLocationSchema)).max(200),
      word: z.string().max(200).optional(),
      no_server: z.string().max(32).optional(),
      warming: z.boolean().optional(),
    })
    .strict() as z.ZodType<PersonaCode_intelligenceCodeIntelLocationsResult>;
export const PersonaCode_intelligenceCodeIntelHoverResultSchema: z.ZodType<PersonaCode_intelligenceCodeIntelHoverResult> =
  z
    .object({
      text: z.string().max(16000),
      markdown: z.boolean().optional(),
      word: z.string().max(200).optional(),
      no_server: z.string().max(32).optional(),
      warming: z.boolean().optional(),
    })
    .strict() as z.ZodType<PersonaCode_intelligenceCodeIntelHoverResult>;
export const PersonaCode_intelligenceCodeIntelSymbolSchema: z.ZodType<PersonaCode_intelligenceCodeIntelSymbol> =
  z
    .object({
      name: z.string().min(1).max(400),
      kind: z.lazy(() => PersonaCode_intelligenceCodeIntelSymbolKindSchema),
      detail: z.string().max(400).optional(),
      container: z.string().max(400).optional(),
      line: z.number().int().min(1),
      col: z.number().int().min(1),
      depth: z.number().int().min(0).max(64),
    })
    .strict() as z.ZodType<PersonaCode_intelligenceCodeIntelSymbol>;
export const PersonaCode_intelligenceCodeIntelSymbolsResultSchema: z.ZodType<PersonaCode_intelligenceCodeIntelSymbolsResult> =
  z
    .object({
      symbols: z.array(z.lazy(() => PersonaCode_intelligenceCodeIntelSymbolSchema)).max(500),
      no_server: z.string().max(32).optional(),
      warming: z.boolean().optional(),
    })
    .strict() as z.ZodType<PersonaCode_intelligenceCodeIntelSymbolsResult>;
export const PersonaCode_intelligenceCodeIntelUnavailableReasonSchema: z.ZodType<PersonaCode_intelligenceCodeIntelUnavailableReason> =
  z.union([
    z.literal("no_provider"),
    z.literal("not_on_machine"),
    z.literal("offline"),
    z.literal("failed"),
  ]) as z.ZodType<PersonaCode_intelligenceCodeIntelUnavailableReason>;
export const PersonaCode_intelligenceCodeIntelStateSchema: z.ZodType<PersonaCode_intelligenceCodeIntelState> =
  z
    .object({
      available: z.boolean(),
      reason: z.lazy(() => PersonaCode_intelligenceCodeIntelUnavailableReasonSchema).optional(),
      extension: z.string().max(200).optional(),
      contribution: z.lazy(() => PersonaManifestCodeIntelligenceContributionIDSchema).optional(),
      name: z.string().max(80).optional(),
      capabilities: z.array(z.lazy(() => PersonaManifestCodeIntelCapabilitySchema)).optional(),
      languages: z
        .array(z.lazy(() => PersonaCode_intelligenceCodeIntelLanguageSchema))
        .max(64)
        .optional(),
      roots: z.array(z.string().max(4096)).max(200).optional(),
    })
    .strict() as z.ZodType<PersonaCode_intelligenceCodeIntelState>;
export const PersonaCode_intelligenceCodeIntelQuerySchema: z.ZodType<PersonaCode_intelligenceCodeIntelQuery> =
  z
    .object({
      path: z.string().min(1).max(4096),
      repo: z.string().max(4096).optional(),
      line: z.number().int().min(1),
      col: z.number().int().min(1),
      revision: z.string().max(64).optional(),
    })
    .strict() as z.ZodType<PersonaCode_intelligenceCodeIntelQuery>;
export const PersonaCode_intelligenceCodeIntelFileQuerySchema: z.ZodType<PersonaCode_intelligenceCodeIntelFileQuery> =
  z
    .object({
      path: z.string().min(1).max(4096),
      repo: z.string().max(4096).optional(),
      revision: z.string().max(64).optional(),
    })
    .strict() as z.ZodType<PersonaCode_intelligenceCodeIntelFileQuery>;
export const PersonaCode_intelligenceCodeIntelRouteErrorCodeSchema: z.ZodType<PersonaCode_intelligenceCodeIntelRouteErrorCode> =
  z.union([
    z.literal("invalid"),
    z.literal("code_intel_unavailable"),
    z.literal("code_intel_not_on_machine"),
    z.literal("code_intel_machine_offline"),
    z.literal("code_intel_forbidden"),
    z.literal("code_intel_not_found"),
    z.literal("code_intel_unsupported"),
    z.literal("code_intel_stale"),
    z.literal("code_intel_timeout"),
    z.literal("code_intel_failed"),
  ]) as z.ZodType<PersonaCode_intelligenceCodeIntelRouteErrorCode>;
export const PersonaCode_intelligenceCodeIntelErrorSchema: z.ZodType<PersonaCode_intelligenceCodeIntelError> =
  z
    .object({
      message: z.string(),
      code: z.lazy(() => PersonaCode_intelligenceCodeIntelRouteErrorCodeSchema),
      revision: z.string().max(64).optional(),
    })
    .strict() as z.ZodType<PersonaCode_intelligenceCodeIntelError>;
export const PersonaManifestSchema = PersonaManifestManifestSchema;
export const PersonaViewSchema = PersonaViewViewSchema;
export const PersonaUIParamsSchema = PersonaProtocolUIParamsSchema;
export const PersonaShortcutRunSchema = PersonaProtocolShortcutRunParamsSchema;
export const PersonaShortcutResultSchema = PersonaProtocolShortcutResultSchema;
/* eslint-enable typescript/consistent-type-definitions, no-shadow, max-nested-callbacks, no-control-regex */
