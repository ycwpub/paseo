import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import {
  encodeHelperInstallFrame,
  HelperInstallOpcode,
  type HelperInstallFrame,
} from "@getpaseo/protocol/security/helper-install-frames";
import { HelperInstallService } from "./service.js";

type Request = Extract<SessionInboundMessage, { type: `security.helper.${string}.request` }>;

export class HelperInstallSession {
  private readonly owners = new Set<object>();
  constructor(
    private readonly service: HelperInstallService,
    private readonly allowed: () => boolean,
    private readonly emit: (source: object, message: SessionOutboundMessage) => void,
    private readonly emitBinary: (source: object, frame: Uint8Array) => Promise<void>,
  ) {}

  dispatch(message: SessionInboundMessage, source?: object): Promise<void> | undefined {
    switch (message.type) {
      case "security.helper.status.request":
      case "security.helper.install.request":
      case "security.helper.subscribe.request":
      case "security.helper.cancel.request":
        return this.handle(message, source);
      default:
        return undefined;
    }
  }

  async handle(message: Request, source?: object): Promise<void> {
    if (!source) return;
    let state = null;
    let error: string | null = null;
    try {
      if (!this.allowed()) {
        this.detach(source);
        throw new Error("安装 helper 需要完整 Host 管理权限");
      }
      switch (message.type) {
        case "security.helper.install.request":
          this.owners.add(source);
          state = await this.service.start(source);
          break;
        case "security.helper.subscribe.request":
          this.service.subscribe(source, message.taskId, (data) => {
            if (!this.allowed()) {
              this.detach(source);
              return;
            }
            const bytes = new TextEncoder().encode(data);
            for (let offset = 0; offset < bytes.length; offset += 65536) {
              void this.emitBinary(
                source,
                encodeHelperInstallFrame({
                  opcode: HelperInstallOpcode.Output,
                  taskId: message.taskId,
                  payload: bytes.subarray(offset, offset + 65536),
                }),
              ).catch(() => this.detach(source));
            }
          });
          state = await this.service.status(source);
          break;
        case "security.helper.cancel.request":
          this.service.cancel(source, message.taskId);
          state = await this.service.status(source);
          break;
        default:
          state = await this.service.status(source);
      }
    } catch (failure) {
      error = failure instanceof Error ? failure.message.slice(0, 2000) : "helper 安装请求失败";
    }
    // Never broadcast task state or authorization output to other sockets.
    this.emit(source, {
      type: message.type.replace(".request", ".response") as Extract<
        SessionOutboundMessage,
        { type: `security.helper.${string}.response` }
      >["type"],
      payload: { requestId: message.requestId, state, error },
    });
  }

  handleFrame(frame: HelperInstallFrame, source?: object): void {
    if (!source) return;
    if (!this.allowed()) {
      this.detach(source);
      return;
    }
    try {
      if (frame.opcode === HelperInstallOpcode.Input) {
        this.service.input(source, frame.taskId, new TextDecoder().decode(frame.payload));
      } else if (frame.opcode === HelperInstallOpcode.Resize) {
        const view = new DataView(
          frame.payload.buffer,
          frame.payload.byteOffset,
          frame.payload.byteLength,
        );
        this.service.resize(source, frame.taskId, view.getUint16(0), view.getUint16(2));
      }
    } catch {
      // Authorization frames must not reach generic raw-message/error logging.
    }
  }

  detach(source: object): void {
    this.service.detach(source);
    this.owners.delete(source);
  }
  cleanup(): void {
    for (const owner of this.owners) this.service.detach(owner);
    this.owners.clear();
  }
}
