import {
  PersonaResponsePayloadSchema,
  isPersonaOperation,
  type PersonaModule,
  type PersonaLane,
  type PersonaJson,
} from "@getpaseo/protocol/persona-rpc";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

export interface PersonaRequestOptions {
  requestId?: string;
  timeout?: number;
}
export class PersonaRpcClient {
  constructor(
    private readonly send: FeatureRpcRequest,
    private readonly installed: () => boolean,
  ) {}
  query(
    module: PersonaModule,
    operation: string,
    input?: PersonaJson,
    options?: PersonaRequestOptions,
  ) {
    return this.request("query", module, operation, input, options);
  }
  mutate(
    module: PersonaModule,
    operation: string,
    input?: PersonaJson,
    options?: PersonaRequestOptions,
  ) {
    return this.request("mutate", module, operation, input, options);
  }
  private async request(
    lane: PersonaLane,
    module: PersonaModule,
    operation: string,
    input?: PersonaJson,
    options: PersonaRequestOptions = {},
  ): Promise<PersonaJson> {
    if (!this.installed())
      throw Object.assign(new Error("Persona runtime is not installed on this daemon"), {
        code: "UNAVAILABLE",
      });
    if (!isPersonaOperation(module, lane, operation))
      throw Object.assign(new Error("Persona operation is not allowed in this lane"), {
        code: "INVALID_OPERATION",
      });
    const requestId = options.requestId ?? globalThis.crypto.randomUUID();
    const payload = PersonaResponsePayloadSchema.parse(
      await this.send({
        requestId,
        timeout: options.timeout,
        message: {
          type: lane === "query" ? "persona.query.request" : "persona.mutate.request",
          payload: { requestId, module, operation, ...(input === undefined ? {} : { input }) },
        },
        responseType: lane === "query" ? "persona.query.response" : "persona.mutate.response",
      }),
    );
    if (
      payload.requestId !== requestId ||
      payload.module !== module ||
      payload.operation !== operation
    )
      throw new Error("Persona response correlation mismatch");
    if (payload.error)
      throw Object.assign(new Error(payload.error.message), { code: payload.error.code });
    if (payload.result === undefined) throw new Error("Persona response has no result");
    return payload.result;
  }
}
