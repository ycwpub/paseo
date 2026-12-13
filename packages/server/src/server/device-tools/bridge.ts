import {
  DeviceToolReceiptAckSchema,
  DeviceToolsDispatchSchema,
} from "../../../../protocol/src/device-tools.js";
import { DeviceToolsService } from "./service.js";

/** Domain dispatch only. Parent owns authentication, transport, timer and native adapters. */
export class DeviceToolsDispatchBridge {
  constructor(private readonly service: DeviceToolsService) {}

  dispatch(principal: string, input: unknown) {
    const message = DeviceToolsDispatchSchema.parse(input);
    switch (message.action) {
      case "register":
        return {
          action: message.action,
          data: this.service.register(principal, message.registration),
        };
      case "connect":
        this.service.connect(principal);
        return { action: message.action, data: null };
      case "devices":
        return { action: message.action, data: this.service.devices(principal) };
      case "set_primary":
        this.service.setPrimary(principal, message.deviceId);
        return { action: message.action, data: null };
      case "set_capabilities":
        return {
          action: message.action,
          data: this.service.setCapabilities(principal, message.change),
        };
      case "revoke":
        this.service.revoke(principal, message.deviceId);
        return { action: message.action, data: null };
      case "enqueue":
        return { action: message.action, data: this.service.enqueue(principal, message.request) };
      case "get":
        return { action: message.action, data: this.service.get(principal, message.requestId) };
      case "next_confirmation":
        return { action: message.action, data: this.service.nextConfirmation(principal) };
      case "confirm":
        return {
          action: message.action,
          data: this.service.confirm(principal, message.confirmation),
        };
      case "claim":
        return { action: message.action, data: this.service.claim(principal) };
      case "receipt": {
        // This returns only after the result and request transaction is durable.
        const request = this.service.receipt(principal, message.receipt);
        const ack = DeviceToolReceiptAckSchema.parse({
          resultId: message.receipt.resultId,
          requestId: request.requestId,
          revision: message.receipt.revision,
          claimId: message.receipt.claimId,
          ownerId: request.ownerId,
          deviceId: request.deviceId,
        });
        return { action: message.action, data: { request, ack } };
      }
      case "reconcile":
        return { action: message.action, data: this.service.reconcile(principal) };
      case "cancel":
        this.service.cancel(principal, message.requestId);
        return { action: message.action, data: null };
      case "revise":
        return { action: message.action, data: this.service.revise(principal, message.change) };
    }
  }

  /** Trusted transport-close hook, deliberately unavailable through dispatch. */
  disconnect(principal: string): void {
    this.service.disconnect(principal);
  }
}
export type DeviceToolsDispatchResult = ReturnType<DeviceToolsDispatchBridge["dispatch"]>;
