import path from "node:path";
import { z } from "zod";
import { LarkDispatchService, type LarkDispatchRecord } from "./lark-dispatch-service.js";

const SourceSchema = z.object({
  principal: z.string().min(1),
  sessionId: z.string().min(1),
  returnAddress: z.string().min(1),
});
const TargetSchema = z.object({
  botId: z.string().min(1),
  appId: z.string().min(1),
  chatId: z.string().min(1),
  deliveryId: z.string().min(1),
  sourceMessageId: z.string().optional(),
  sourceChatId: z.string().optional(),
});
const RegisterInputSchema = z.object({
  paseoHome: z.string().min(1),
  operation: z.literal("register"),
  source: SourceSchema,
  target: TargetSchema,
  taskId: z.string().min(1),
});
const GetInputSchema = z.object({
  paseoHome: z.string().min(1),
  operation: z.literal("get"),
  dispatchId: z.string().min(1),
});
const ListInputSchema = z.object({
  paseoHome: z.string().min(1),
  operation: z.literal("list"),
});
const InputSchema = z.discriminatedUnion("operation", [
  RegisterInputSchema,
  GetInputSchema,
  ListInputSchema,
]);

export type LarkDispatchCommandInput = z.infer<typeof InputSchema>;
export type LarkDispatchRegisterInput = z.infer<typeof RegisterInputSchema>;
export type LarkDispatchGetInput = z.infer<typeof GetInputSchema>;
export type LarkDispatchListInput = z.infer<typeof ListInputSchema>;

export type LarkDispatchCommandResult =
  | {
      operation: "register";
      dispatchId: string;
      capability: string;
      record: LarkDispatchRecord;
    }
  | { operation: "get"; dispatchId: string; record: LarkDispatchRecord }
  | { operation: "list"; records: LarkDispatchRecord[] };

/** 派单账本与密钥路径；与 transport/bootstrap 完全一致，保证 daemon 与 CLI 共享同一账本。 */
export function larkDispatchServicePaths(paseoHome: string): {
  filePath: string;
  secretPath: string;
} {
  return {
    filePath: path.join(paseoHome, "channels", "lark-dispatches.json"),
    secretPath: path.join(paseoHome, "channels", "lark-dispatch-secret"),
  };
}

/**
 * 本地派单登记/查询出口。register 由 reporter 宿主驱动，返回的 capability 供其后续 accept/complete；
 * get/list 只读查询，与 daemon 进程共享同一账本文件。
 */
export function runLocalLarkDispatch(
  input: LarkDispatchRegisterInput,
): Extract<LarkDispatchCommandResult, { operation: "register" }>;
export function runLocalLarkDispatch(
  input: LarkDispatchGetInput,
): Extract<LarkDispatchCommandResult, { operation: "get" }>;
export function runLocalLarkDispatch(
  input: LarkDispatchListInput,
): Extract<LarkDispatchCommandResult, { operation: "list" }>;
export function runLocalLarkDispatch(input: LarkDispatchCommandInput): LarkDispatchCommandResult {
  const query = InputSchema.parse(input);
  const service = new LarkDispatchService(larkDispatchServicePaths(query.paseoHome));
  switch (query.operation) {
    case "register": {
      const { dispatchId, capability, record } = service.register({
        source: query.source,
        target: query.target,
        taskId: query.taskId,
      });
      return { operation: "register", dispatchId, capability, record };
    }
    case "get": {
      const record = service.get(query.dispatchId);
      if (!record) throw new Error(`Lark dispatch not found: ${query.dispatchId}`);
      return { operation: "get", dispatchId: query.dispatchId, record };
    }
    case "list": {
      return { operation: "list", records: service.listActive() };
    }
  }
}
