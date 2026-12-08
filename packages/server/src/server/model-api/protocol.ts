import { z } from "zod";
import type { ModelApiConfig } from "./config.js";

/**
 * B17 loopback 模型 API —— 协议。
 *
 * non-stream Chat Completions 子集：显式 role 白名单（system/user/assistant），不宣称
 * native role 无损透传或完整 OpenAI API。客户端 functions 仅作提案校验，绝不执行。
 * response_format=json_schema 时用有界 JSON Schema 子集校验模型输出。
 */

export const ChatMessageSchema = z.object({
  role: z.enum(["system", "user", "assistant"]),
  content: z.string(),
});

export const FunctionProposalSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  parameters: z.unknown().optional(),
});

export const ResponseFormatSchema = z.object({
  type: z.literal("json_schema"),
  json_schema: z.object({
    name: z.string().min(1),
    schema: z.unknown(),
  }),
});

export const ChatCompletionRequestSchema = z.object({
  model: z.string().min(1),
  messages: z.array(ChatMessageSchema).min(1),
  functions: z.array(FunctionProposalSchema).optional(),
  response_format: ResponseFormatSchema.optional(),
  max_tokens: z.number().int().positive().optional(),
});

export type ChatMessage = z.infer<typeof ChatMessageSchema>;
export type ChatCompletionRequest = z.infer<typeof ChatCompletionRequestSchema>;

export function parseChatCompletionRequest(input: unknown): ChatCompletionRequest {
  return ChatCompletionRequestSchema.parse(input);
}

/**
 * 解析 raw 请求体并强制 maxBodyBytes 上限（UTF-8 字节数），超限抛错。route 层读取原始
 * body 后调用本函数，保证 bounded body 闭环。
 */
export function parseChatCompletionRequestBody(
  config: ModelApiConfig,
  raw: string,
): ChatCompletionRequest {
  if (Buffer.byteLength(raw, "utf8") > config.maxBodyBytes) {
    throw new Error("request body exceeds maxBodyBytes");
  }
  return parseChatCompletionRequest(JSON.parse(raw));
}

/** 有界 JSON Schema 子集（用于 response_format 输出校验）。 */
export interface JsonSchema {
  type?: "object" | "string" | "number" | "integer" | "boolean" | "array" | "null";
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  additionalProperties?: boolean;
}

const PRIMITIVE_CHECKS: Record<string, (value: unknown) => string | null> = {
  string: (value) => (typeof value === "string" ? null : "expected string"),
  integer: (value) => (Number.isInteger(value) ? null : "expected integer"),
  number: (value) => (typeof value === "number" ? null : "expected number"),
  boolean: (value) => (typeof value === "boolean" ? null : "expected boolean"),
  null: (value) => (value === null ? null : "expected null"),
};

function validateObject(schema: JsonSchema, value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "expected object";
  }
  const record = value as Record<string, unknown>;
  for (const key of schema.required ?? []) {
    if (!Object.hasOwn(record, key)) return `missing required property: ${key}`;
  }
  for (const [key, child] of Object.entries(schema.properties ?? {})) {
    if (Object.hasOwn(record, key)) {
      const error = validateJsonSchema(child, record[key]);
      if (error) return `${key}: ${error}`;
    }
  }
  if (schema.additionalProperties === false) {
    const allowed = new Set(Object.keys(schema.properties ?? {}));
    for (const key of Object.keys(record)) {
      if (!allowed.has(key)) return `unexpected property: ${key}`;
    }
  }
  return null;
}

function validateArray(schema: JsonSchema, value: unknown): string | null {
  if (!Array.isArray(value)) return "expected array";
  if (!schema.items) return null;
  for (const item of value) {
    const error = validateJsonSchema(schema.items, item);
    if (error) return error;
  }
  return null;
}

/** 校验 value 是否符合 schema，返回错误描述；通过返回 null。 */
export function validateJsonSchema(
  schema: JsonSchema | null | undefined,
  value: unknown,
): string | null {
  if (!schema || typeof schema !== "object") return "invalid schema";
  if (schema.type === "object") return validateObject(schema, value);
  if (schema.type === "array") return validateArray(schema, value);
  if (!schema.type) return null;
  return (PRIMITIVE_CHECKS[schema.type] ?? (() => null))(value);
}

/** 校验模型输出是否符合 response_format 的 JSON schema；不指定 response_format 时不校验。 */
export function validateResponseOutput(
  responseFormat: ChatCompletionRequest["response_format"],
  output: string,
): string | null {
  if (!responseFormat) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return "output is not valid JSON";
  }
  const rawSchema = responseFormat.json_schema.schema;
  if (rawSchema === null || typeof rawSchema !== "object") return "invalid schema";
  return validateJsonSchema(rawSchema as JsonSchema, parsed);
}
