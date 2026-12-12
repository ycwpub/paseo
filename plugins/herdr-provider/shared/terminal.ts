import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const terminal = defineRpc({
  name: "terminal",
  input: z.discriminatedUnion("operation", [
    z.object({
      sessionId: z.string().min(1),
      attachmentId: z.string().min(1),
      operation: z.literal("input"),
      data: z.string().max(65536),
    }),
    z.object({
      sessionId: z.string().min(1),
      attachmentId: z.string().min(1),
      operation: z.literal("resize"),
      cols: z.number().int().min(1).max(1000),
      rows: z.number().int().min(1).max(1000),
    }),
    z.object({
      sessionId: z.string().min(1),
      attachmentId: z.string().min(1),
      operation: z.literal("detach"),
    }),
    z.object({ sessionId: z.string().min(1), operation: z.literal("read") }),
    z.object({
      sessionId: z.string().min(1),
      operation: z.literal("text"),
      text: z.string().min(1).max(65536),
    }),
    z.object({
      sessionId: z.string().min(1),
      operation: z.literal("keys"),
      keys: z.array(z.string().min(1).max(64)).min(1).max(32),
    }),
  ]),
  output: z.object({ text: z.string().optional() }),
});

export const terminalStream = defineSubscription({
  name: "terminal.stream",
  input: z.object({
    sessionId: z.string().min(1),
    attachmentId: z.string().min(1).max(128),
    mode: z.enum(["control", "observe"]).default("control"),
  }),
  event: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("ready"),
      transport: z.enum(["herdr-cli-stream", "herdr-socket-fallback"]),
    }),
    z.object({ type: z.literal("output"), data: z.string() }),
    z.object({ type: z.literal("exit"), exitCode: z.number().int() }),
    z.object({ type: z.literal("error"), message: z.string() }),
  ]),
});
