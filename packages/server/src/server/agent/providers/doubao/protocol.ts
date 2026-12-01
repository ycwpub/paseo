import { z } from "zod";
import type {
  AgentModelDefinition,
  AgentTimelineItem,
  ImportableProviderSession,
  ToolCallDetail,
} from "../../agent-sdk-types.js";

const TextBlockSchema = z.object({ type: z.literal("text"), text: z.string() });
const ContentBlockSchema = z.discriminatedUnion("type", [
  TextBlockSchema,
  z.object({
    type: z.literal("tool_use"),
    id: z.string(),
    name: z.string(),
    input: z.unknown().optional(),
    input_status: z.string().optional(),
  }),
  z.object({
    type: z.literal("tool_result"),
    tool_use_id: z.string(),
    is_error: z.boolean().optional(),
    content: z.union([z.string(), z.array(TextBlockSchema)]).optional(),
    content_status: z.string().optional(),
  }),
]);
const FrameSchema = z.object({
  type: z.string(),
  session_id: z.string().regex(/^\d+$/).optional(),
  message_id: z.string().optional(),
  message: z
    .object({
      id: z.string(),
      content: z.array(ContentBlockSchema),
    })
    .optional(),
  event: z
    .object({
      type: z.string(),
      delta: z.object({ type: z.string(), text: z.string().optional() }).optional(),
    })
    .optional(),
  is_error: z.boolean().optional(),
  error: z.object({ code: z.string().optional(), message: z.string().optional() }).optional(),
  errors: z.array(z.string()).optional(),
  result: z.object({ type: z.string(), content: z.string().optional() }).optional(),
});
type DoubaoFrame = z.infer<typeof FrameSchema>;
type DoubaoContentBlock = z.infer<typeof ContentBlockSchema>;

export type DoubaoTerminal =
  | { status: "completed" }
  | { status: "failed"; error: string; code?: string };

export interface DoubaoMappedFrame {
  sessionId?: string;
  items: AgentTimelineItem[];
  terminal?: DoubaoTerminal;
}

interface TrackedTool {
  name: string;
  input: unknown;
  inputStatus?: string;
}

function inputRecord(input: unknown): Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

function incompleteToolDetail(
  tool: TrackedTool,
  output?: string,
  outputStatus?: string,
): ToolCallDetail | undefined {
  if (
    tool.inputStatus === "truncated" ||
    tool.inputStatus === "unavailable" ||
    outputStatus === "truncated" ||
    outputStatus === "unavailable"
  ) {
    return {
      type: "plain_text",
      label: tool.name,
      text: [
        tool.inputStatus && tool.inputStatus !== "available" ? `输入：${tool.inputStatus}` : "",
        outputStatus && outputStatus !== "available" ? `输出：${outputStatus}` : "",
        output ?? "",
      ]
        .filter(Boolean)
        .join("\n"),
      icon: "wrench",
    };
  }
  return undefined;
}

function toolDetail(tool: TrackedTool, output?: string, outputStatus?: string): ToolCallDetail {
  const incomplete = incompleteToolDetail(tool, output, outputStatus);
  if (incomplete) return incomplete;
  const input = inputRecord(tool.input);
  const filePath = typeof input.file_path === "string" ? input.file_path : undefined;
  if (tool.name === "Bash" && typeof input.command === "string") {
    return { type: "shell", command: input.command, ...(output === undefined ? {} : { output }) };
  }
  if (tool.name === "Read" && filePath) {
    return { type: "read", filePath, ...(output === undefined ? {} : { content: output }) };
  }
  if (tool.name === "Write" && filePath) {
    return {
      type: "write",
      filePath,
      ...(typeof input.content === "string" ? { content: input.content } : {}),
    };
  }
  if (tool.name === "Edit" && filePath) {
    return {
      type: "edit",
      filePath,
      ...(typeof input.old_string === "string" ? { oldString: input.old_string } : {}),
      ...(typeof input.new_string === "string" ? { newString: input.new_string } : {}),
    };
  }
  return { type: "unknown", input: tool.input, output: output ?? null };
}

/** Paseo's timeline accepts deltas. Native snapshots are reconciled by message identity. */
export class DoubaoStreamMapper {
  private readonly textById = new Map<string, { emitted: string; native: string }>();
  private readonly tools = new Map<string, TrackedTool>();
  private readonly completedTools = new Set<string>();
  private terminalSeen = false;

  consume(value: unknown): DoubaoMappedFrame {
    const frame = FrameSchema.parse(value);
    if (this.terminalSeen) throw new Error("Doubao emitted data after its terminal result");
    const items: AgentTimelineItem[] = [];
    const mapped: DoubaoMappedFrame = { sessionId: frame.session_id, items };
    if (frame.type === "stream_event") this.consumeDelta(frame, items);
    if ((frame.type === "assistant" || frame.type === "user") && frame.message) {
      this.consumeMessage(frame, items);
    }
    if (frame.type === "result") mapped.terminal = this.consumeResult(frame, items);
    return mapped;
  }

  private consumeDelta(frame: DoubaoFrame, items: AgentTimelineItem[]): void {
    if (frame.event?.type === "content_block_delta" && frame.event.delta?.type === "text_delta") {
      if (!frame.message_id) throw new Error("Doubao text delta has no message identity");
      const text = frame.event.delta.text ?? "";
      const previous = this.textById.get(frame.message_id) ?? { emitted: "", native: "" };
      this.textById.set(frame.message_id, {
        emitted: previous.emitted + text,
        native: previous.native + text,
      });
      if (text) items.push({ type: "assistant_message", messageId: frame.message_id, text });
    }
  }

  private consumeMessage(frame: DoubaoFrame, items: AgentTimelineItem[]): void {
    if (frame.message) {
      const textBlocks = frame.message.content.filter((block) => block.type === "text");
      if (frame.type === "assistant" && textBlocks.length) {
        this.snapshot(frame.message.id, textBlocks.map((block) => block.text).join(""), items);
      }
      for (const block of frame.message.content) {
        this.consumeTool(block, items);
      }
    }
  }

  private consumeTool(block: DoubaoContentBlock, items: AgentTimelineItem[]): void {
    if (block.type === "tool_use") {
      if (block.input === undefined && !block.input_status) {
        throw new Error("Doubao tool input is missing without a native status");
      }
      const tool = { name: block.name, input: block.input, inputStatus: block.input_status };
      this.tools.set(block.id, tool);
      if (!this.completedTools.has(block.id))
        items.push({
          type: "tool_call",
          callId: block.id,
          name: tool.name,
          detail: toolDetail(tool),
          status: "running",
          error: null,
          ...(tool.inputStatus ? { metadata: { inputStatus: tool.inputStatus } } : {}),
        });
    }
    if (block.type !== "tool_result" || this.completedTools.has(block.tool_use_id)) return;
    const tool = this.tools.get(block.tool_use_id);
    if (!tool) throw new Error(`Doubao tool result has no call: ${block.tool_use_id}`);
    if (block.content === undefined && !block.content_status) {
      throw new Error("Doubao tool output is missing without a native status");
    }
    const output =
      typeof block.content === "string"
        ? block.content
        : block.content?.map((text) => text.text).join("\n");
    this.completedTools.add(block.tool_use_id);
    const base = {
      type: "tool_call" as const,
      callId: block.tool_use_id,
      name: tool.name,
      detail: toolDetail(tool, output, block.content_status),
      ...(tool.inputStatus || block.content_status
        ? {
            metadata: {
              ...(tool.inputStatus ? { inputStatus: tool.inputStatus } : {}),
              ...(block.content_status ? { outputStatus: block.content_status } : {}),
            },
          }
        : {}),
    };
    items.push(
      block.is_error
        ? { ...base, status: "failed", error: output }
        : { ...base, status: "completed", error: null },
    );
  }

  private consumeResult(frame: DoubaoFrame, items: AgentTimelineItem[]): DoubaoTerminal {
    this.terminalSeen = true;
    if (frame.is_error)
      return {
        status: "failed",
        error: frame.errors?.join("\n") || frame.error?.message || "Doubao turn failed",
        code: frame.error?.code,
      };
    if (frame.result?.type === "text" && frame.result.content) {
      if (!frame.message_id) throw new Error("Doubao result has no message identity");
      this.snapshot(frame.message_id, frame.result.content, items);
    }
    return { status: "completed" };
  }

  cancelTools(): AgentTimelineItem[] {
    return [...this.tools]
      .filter(([id]) => !this.completedTools.has(id))
      .map(([id, tool]) => ({
        type: "tool_call",
        callId: id,
        name: tool.name,
        detail: toolDetail(tool),
        status: "canceled",
        error: null,
      }));
  }

  private snapshot(id: string, text: string, items: AgentTimelineItem[]): void {
    const previous = this.textById.get(id) ?? { emitted: "", native: "" };
    // Native completed/replaced snapshots can collapse tool commentary to the final suffix.
    // Keep the live commentary and move the native comparison baseline without re-emitting it.
    if (previous.emitted.endsWith(text)) {
      this.textById.set(id, { emitted: previous.emitted, native: text });
      return;
    }
    if (!text.startsWith(previous.native)) {
      throw new Error(`Doubao changed an already emitted text snapshot: ${id}`);
    }
    const suffix = text.slice(previous.native.length);
    this.textById.set(id, { emitted: previous.emitted + suffix, native: text });
    if (suffix) items.push({ type: "assistant_message", messageId: id, text: suffix });
  }
}

const ModelsSchema = z.object({
  result: z.object({
    models: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        is_default: z.boolean(),
        efforts: z.array(z.string()).optional(),
        default_effort: z.string().optional(),
      }),
    ),
  }),
});

export function parseDoubaoModels(value: unknown): AgentModelDefinition[] {
  return ModelsSchema.parse(value).result.models.map((model) => ({
    provider: "doubao",
    id: model.id,
    label: model.name,
    isDefault: model.is_default,
    thinkingOptions: model.efforts?.map((id) => ({
      id,
      label: id,
      isDefault: id === model.default_effort,
    })),
    defaultThinkingOptionId: model.default_effort,
  }));
}

export function parseDoubaoHistory(value: unknown): AgentTimelineItem[] {
  const pairs = z.array(z.object({ query: z.string(), response: z.string() })).parse(value);
  return pairs.flatMap((pair, index): AgentTimelineItem[] => [
    { type: "user_message", messageId: `doubao:history:${index}:user`, text: pair.query },
    {
      type: "assistant_message",
      messageId: `doubao:history:${index}:assistant`,
      text: pair.response,
    },
  ]);
}

export function parseDoubaoSessions(value: unknown): ImportableProviderSession[] {
  const result = z
    .object({
      result: z.object({
        sessions: z.array(
          z.object({
            session_id: z.string().regex(/^\d+$/),
            title: z.string().optional(),
            cwd: z.string().optional(),
            updated_at: z.string().datetime({ offset: true }),
          }),
        ),
      }),
    })
    .parse(value).result;
  // Remote sessions without a known working directory cannot be resumed safely here.
  return result.sessions.flatMap((session) =>
    session.cwd
      ? [
          {
            providerHandleId: session.session_id,
            cwd: session.cwd,
            title: session.title ?? null,
            firstPromptPreview: null,
            lastPromptPreview: null,
            lastActivityAt: new Date(session.updated_at),
          },
        ]
      : [],
  );
}
