import type { SessionInboundMessage } from "@getpaseo/protocol/messages";
import type { HelperInstallState } from "@getpaseo/protocol/security/helper-install-rpc-schemas";
import {
  decodeHelperInstallFrame,
  encodeHelperInstallFrame,
  HelperInstallOpcode,
} from "@getpaseo/protocol/security/helper-install-frames";

type HelperRequest = Extract<
  SessionInboundMessage,
  {
    type: `security.helper.${string}.request`;
  }
>;
type WithoutRequestId<T> = T extends unknown ? Omit<T, "requestId"> : never;
export interface HelperInstallClientTransport {
  request(message: WithoutRequestId<HelperRequest>): Promise<{
    state: HelperInstallState | null;
    error: string | null;
  }>;
  sendBinary(frame: Uint8Array): void;
}

export class HelperInstallClient {
  private readonly outputs = new Map<string, Set<(output: Uint8Array) => void>>();
  constructor(private readonly transport: HelperInstallClientTransport) {}

  status() {
    return this.transport.request({ type: "security.helper.status.request" });
  }
  start() {
    return this.transport.request({ type: "security.helper.install.request" });
  }
  subscribe(taskId: string) {
    return this.transport.request({ type: "security.helper.subscribe.request", taskId });
  }
  cancel(taskId: string) {
    return this.transport.request({ type: "security.helper.cancel.request", taskId });
  }
  input(taskId: string, data: string): void {
    this.transport.sendBinary(
      encodeHelperInstallFrame({
        opcode: HelperInstallOpcode.Input,
        taskId,
        payload: new TextEncoder().encode(data),
      }),
    );
  }
  resize(taskId: string, cols: number, rows: number): void {
    const payload = new Uint8Array(4);
    const view = new DataView(payload.buffer);
    view.setUint16(0, cols);
    view.setUint16(2, rows);
    this.transport.sendBinary(
      encodeHelperInstallFrame({ opcode: HelperInstallOpcode.Resize, taskId, payload }),
    );
  }
  onOutput(taskId: string, listener: (output: Uint8Array) => void): () => void {
    const listeners = this.outputs.get(taskId) ?? new Set();
    listeners.add(listener);
    this.outputs.set(taskId, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.outputs.delete(taskId);
    };
  }
  handleFrame(bytes: Uint8Array): boolean {
    if (!Object.values(HelperInstallOpcode).some((opcode) => opcode === bytes[0])) return false;
    const frame = decodeHelperInstallFrame(bytes);
    if (frame?.opcode === HelperInstallOpcode.Output) {
      for (const listener of this.outputs.get(frame.taskId) ?? []) listener(frame.payload);
    }
    return true;
  }
  clear(): void {
    this.outputs.clear();
  }
}
