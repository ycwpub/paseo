import type {
  ProcessManagementAction,
  ProcessManagementResult,
} from "@getpaseo/protocol/process-management";

export interface ProcessManagementClient {
  requestProcessManagement(
    action: ProcessManagementAction,
  ): Promise<{ requestId: string; result: ProcessManagementResult | null; error: string | null }>;
}

export async function manageProcess(
  client: ProcessManagementClient,
  action: ProcessManagementAction,
): Promise<ProcessManagementResult> {
  const payload = await client.requestProcessManagement(action);
  if (payload.error !== null) throw new Error(payload.error);
  if (payload.result === null) throw new Error("Missing process management result");
  return payload.result;
}
