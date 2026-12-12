import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const formats = ["openai-chat", "openai-responses", "anthropic-messages"] as const;
export const endpointSchema = z.object({
  format: z.enum(formats),
  baseUrl: z.string().max(2000),
  model: z.string().trim().min(1).max(160),
  apiKey: z.string().max(8000).optional(),
  auth: z.enum(["api-key", "bearer"]).optional(),
  systemPrompt: z.string().max(16000).optional(),
  maxTokens: z.number().int().min(1).max(128000).optional(),
  temperature: z.number().min(0).max(1).optional(),
  timeoutMs: z.number().int().min(1000).max(120000).optional(),
});
export type Endpoint = z.infer<typeof endpointSchema>;
const publicEndpoint = endpointSchema
  .omit({ apiKey: true })
  .partial()
  .extend({ configured: z.boolean(), apiKeySet: z.boolean() });
const candidate = endpointSchema
  .omit({ apiKey: true })
  .extend({ id: z.string(), source: z.string(), label: z.string(), apiKeySet: z.boolean() });
export const modelStateSchema = publicEndpoint.extend({
  candidates: z.array(candidate).default([]),
  diagnostics: z.array(z.string()).default([]),
});
export type ModelState = z.infer<typeof modelStateSchema>;
export const modelStateRpc = defineRpc({
  name: "creative.model.state",
  input: z.object({ discover: z.boolean().default(false) }),
  output: modelStateSchema,
});
export const modelSaveRpc = defineRpc({
  name: "creative.model.save",
  input: z.discriminatedUnion("action", [
    z.object({ action: z.literal("save"), endpoint: endpointSchema }),
    z.object({ action: z.literal("adopt"), id: z.string() }),
    z.object({ action: z.literal("clear") }),
  ]),
  output: modelStateSchema,
});

export const assistSchema = z.object({
  mode: z.enum([
    "prompt_write",
    "prompt_optimize",
    "message_polish",
    "title_generate",
    "description_polish",
    "regex_generate",
  ]),
  action: z.enum(["write", "optimize", "concise", "structure", "generate"]).optional(),
  text: z.string().max(40000).default(""),
  instruction: z.string().max(4000).optional(),
  context: z.record(z.string(), z.unknown()).optional(),
  timeoutMs: z.number().int().min(1000).max(120000).optional(),
});
export type AssistInput = z.infer<typeof assistSchema>;
export const assistResultSchema = z.object({
  text: z.string(),
  model: z.string(),
  truncated: z.boolean(),
  pattern: z.string().optional(),
  flags: z.string().optional(),
  explanation: z.string().optional(),
});
export type AssistResult = z.infer<typeof assistResultSchema>;
export const assistStream = defineSubscription({
  name: "creative.assist.stream",
  input: assistSchema,
  event: z.discriminatedUnion("type", [
    z.object({ type: z.literal("delta"), text: z.string() }),
    z.object({ type: z.literal("done"), result: assistResultSchema }),
    z.object({ type: z.literal("error"), code: z.string() }),
  ]),
});
export const modelTestRpc = defineRpc({
  name: "creative.model.test",
  input: z.object({}),
  output: z.object({ ok: z.boolean(), code: z.string(), model: z.string().optional() }),
});

export const paletteSchema = z
  .object({
    background: z.string(),
    foreground: z.string(),
    raised: z.string(),
    control: z.string(),
    border: z.string(),
    accent: z.string(),
    mutedForeground: z.string(),
    ring: z.string(),
    sidebar: z.string(),
    sidebarHover: z.string(),
    sidebarSelected: z.string(),
    surface3: z.string(),
    surface4: z.string(),
    foregroundExtraMuted: z.string(),
  })
  .strict();
export type Palette = z.infer<typeof paletteSchema>;
export const semanticKeys = [
  "bgCanvas",
  "bgSidebar",
  "bgSurface",
  "bgSurfaceHover",
  "bgElevated",
  "bgBubbleUser",
  "bgCode",
  "textPrimary",
  "textSecondary",
  "textMuted",
  "textInverse",
  "borderSubtle",
  "borderStrong",
  "accent",
  "accentSoft",
  "accentForeground",
  "success",
  "warning",
  "danger",
  "info",
] as const;
export const themeSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().trim().min(1).max(100),
  description: z.string().max(1000).default(""),
  appearance: z.enum(["light", "dark"]),
  colors: paletteSchema,
  tokens: z.record(z.enum(semanticKeys), z.string()),
  source: z.enum(["custom", "ai", "vscode"]).default("custom"),
  adjustments: z
    .array(z.object({ key: z.string(), before: z.string(), after: z.string(), ratio: z.number() }))
    .default([]),
});
export type CreativeTheme = z.infer<typeof themeSchema>;
export const preferencesSchema = z.object({
  mode: z.enum(["system", "light", "dark"]).default("system"),
  lightId: z.string().optional(),
  darkId: z.string().optional(),
});
export const themesStateSchema = z.object({
  revision: z.number().int().nonnegative(),
  themes: z.array(themeSchema),
  preferences: preferencesSchema,
});
export type ThemesState = z.infer<typeof themesStateSchema>;
export const themeInputSchema = themeSchema
  .omit({ colors: true, tokens: true, adjustments: true, id: true })
  .partial()
  .extend({
    id: z.string().max(100).optional(),
    name: z.string().trim().min(1).max(100),
    appearance: z.enum(["light", "dark"]),
    colors: paletteSchema.partial().optional(),
    tokens: z.partialRecord(z.enum(semanticKeys), z.string()).optional(),
  });
export type ThemeInput = z.infer<typeof themeInputSchema>;
export const themesStateRpc = defineRpc({
  name: "creative.themes.state",
  input: z.object({}),
  output: themesStateSchema,
});
export const themesWatch = defineSubscription({
  name: "creative.themes.watch",
  input: z.object({}),
  event: themesStateSchema,
});
export const themeSaveRpc = defineRpc({
  name: "creative.themes.save",
  input: themeInputSchema,
  output: themeSchema,
});
export const themeDeleteRpc = defineRpc({
  name: "creative.themes.delete",
  input: z.object({ id: z.string() }),
  output: themesStateSchema,
});
export const themePreferencesRpc = defineRpc({
  name: "creative.themes.preferences",
  input: preferencesSchema,
  output: themesStateSchema,
});
export const themeExportRpc = defineRpc({
  name: "creative.themes.export",
  input: z.object({}),
  output: z.object({ content: z.string() }),
});
export const themeImportRpc = defineRpc({
  name: "creative.themes.import",
  input: z.object({ content: z.string().max(8 * 1024 * 1024) }),
  output: themesStateSchema,
});
export const vscodeInputSchema = z.object({
  source: z.string().max(2000).optional(),
  jsonText: z
    .string()
    .max(4 * 1024 * 1024)
    .optional(),
  fileBase64: z
    .string()
    .max(70 * 1024 * 1024)
    .optional(),
  variant: z.string().optional(),
  previewOnly: z.boolean().default(true),
});
export const vscodeImportRpc = defineRpc({
  name: "creative.themes.vscode",
  input: vscodeInputSchema,
  output: z.array(themeSchema),
});
export const themeGenerateRpc = defineRpc({
  name: "creative.themes.generate",
  input: z.object({
    prompt: z.string().min(1).max(4000),
    appearance: z.enum(["light", "dark"]).default("dark"),
    save: z.boolean().default(false),
  }),
  output: themeSchema,
});

export const redactionRules = ["tokens", "headers", "urls", "fields"] as const;
export const traceOptionsSchema = z
  .object({
    agentId: z.string().min(1),
    turnId: z.string().min(1).optional(),
    scope: z.enum(["session", "turn"]).optional(),
    lang: z.enum(["zh", "en"]).default("zh"),
    format: z.enum(["md", "json"]).default("md"),
    raw: z.boolean().default(false),
    confirmRaw: z.boolean().default(false),
    rules: z.array(z.enum(redactionRules)).default([...redactionRules]),
    pageSize: z.number().int().min(1).max(500).default(200),
  })
  .superRefine((value, context) => {
    if ((value.scope === "turn" && !value.turnId) || (value.scope === "session" && value.turnId))
      context.addIssue({ code: "custom", message: "TRACE_SCOPE_TURN_MISMATCH", path: ["turnId"] });
  });
export type TraceOptions = z.input<typeof traceOptionsSchema>;
export const traceSessionsRpc = defineRpc({
  name: "creative.trace.sessions",
  input: z.object({ cursor: z.string().optional() }),
  output: z.object({
    sessions: z.array(z.object({ agentId: z.string(), title: z.string() })),
    nextCursor: z.string().optional(),
  }),
});
export const traceTurnsRpc = defineRpc({
  name: "creative.trace.turns",
  input: z.object({ agentId: z.string().min(1) }),
  output: z.object({
    turns: z.array(
      z.object({
        turnId: z.string(),
        prompt: z.string(),
        firstSequence: z.number(),
        lastSequence: z.number(),
      }),
    ),
    snapshotMaxSequence: z.number(),
  }),
});
export const traceResultSchema = z.object({
  content: z.string(),
  filename: z.string(),
  path: z.string().optional(),
  contentType: z.string(),
  snapshotMaxSequence: z.number(),
  redactionCount: z.number(),
  countsByRule: z.record(z.string(), z.number()),
  warning: z.string(),
  gaps: z.array(z.string()),
});
export const traceExportRpc = defineRpc({
  name: "creative.trace.export",
  input: traceOptionsSchema,
  output: traceResultSchema,
});
export const imageOptionsSchema = z.object({
  maskedBlockKeys: z.array(z.string().max(200)).max(2000).default([]),
  selectedIds: z.array(z.string()).max(2000).default([]),
  turnId: z.string().optional(),
  scope: z.enum(["with_prompt", "reply_only", "multiple"]).default("with_prompt"),
  detail: z.enum(["messages_only", "compact", "expanded"]).default("messages_only"),
  includeActivities: z.boolean().default(false),
  maskPaths: z.boolean().default(true),
  maskIps: z.boolean().default(true),
  maskedIds: z.array(z.string()).default([]),
});
export type ImageOptions = z.input<typeof imageOptionsSchema>;
export const imageEntrySchema = z.object({
  id: z.string(),
  turnId: z.string().optional(),
  kind: z.string(),
  text: z.string(),
  timestamp: z.string().optional(),
  blocks: z
    .array(
      z.object({ key: z.string(), type: z.string(), markdown: z.string(), masked: z.boolean() }),
    )
    .optional(),
});
export type ImageBlock = NonNullable<z.infer<typeof imageEntrySchema>["blocks"]>[number];
export const traceImageRpc = defineRpc({
  name: "creative.trace.image",
  input: z.object({ agentId: z.string().min(1), options: imageOptionsSchema }),
  output: z.object({
    entries: z.array(imageEntrySchema),
    snapshotMaxSequence: z.number(),
    warning: z.string(),
  }),
});
export const imageStyleSchema = z.object({
  title: z.string().max(200).default("会话分享"),
  width: z.number().int().min(480).max(1600).default(960),
  appearance: z.enum(["light", "dark"]).default("light"),
  hideSender: z.boolean().default(false),
  showFooter: z.boolean().default(true),
});
export const traceImageRenderRpc = defineRpc({
  name: "creative.trace.image-render",
  input: z.object({
    agentId: z.string().min(1),
    options: imageOptionsSchema,
    style: imageStyleSchema,
  }),
  output: z.object({
    pngBase64: z.string(),
    path: z.string(),
    filename: z.string(),
    width: z.number(),
    height: z.number(),
    snapshotMaxSequence: z.number(),
    warning: z.string(),
  }),
});

export const traceShareRpc = defineRpc({
  name: "creative.trace.share",
  input: z.object({
    agentId: z.string().min(1),
    snapshotMaxSequence: z.number().int().nonnegative(),
    options: imageOptionsSchema,
    style: imageStyleSchema,
    confirmed: z.boolean().default(false),
  }),
  output: z.object({
    shareId: z.string(),
    title: z.string(),
    createdAt: z.string(),
    url: z.string().url(),
    imageUrl: z.string().url(),
  }),
});
export const traceShareDeleteRpc = defineRpc({
  name: "creative.trace.share-delete",
  input: z.object({ shareId: z.string().min(1), confirmed: z.boolean().default(false) }),
  output: z.object({ deleted: z.boolean() }),
});

export function pushUndo(history: readonly string[], value: string): string[] {
  return history.at(-1) === value ? [...history] : [...history, value].slice(-20);
}
export function popUndo(history: readonly string[]): {
  value: string | undefined;
  history: string[];
} {
  return { value: history.at(-1), history: history.slice(0, -1) };
}
