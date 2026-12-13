import React from "react";
import { render } from "@testing-library/react";
import { vi } from "vitest";
import { PersonaRpcClient } from "../../../client/src/persona-rpc-client";
import type { PersonaJson } from "@getpaseo/protocol/persona-rpc";
import { PersonaProvider } from "./context";
import type { Capabilities, PersonaTransport } from "./rpc";

export function rpcFixture(reads: Record<string, unknown> = {}) {
  const send = vi.fn(
    async ({ message }: Parameters<ConstructorParameters<typeof PersonaRpcClient>[0]>[0]) => {
      const p = message.payload as {
        requestId: string;
        module: string;
        operation: string;
        input: PersonaJson;
      };
      const value = reads[`${p.module}/${p.operation}`];
      const result = typeof value === "function" ? await value(p.input) : (value ?? []);
      return { requestId: p.requestId, module: p.module, operation: p.operation, result };
    },
  );
  const rpc = new PersonaRpcClient(send, () => true);
  const client: PersonaTransport = {
    personaQuery: rpc.query.bind(rpc),
    personaMutate: rpc.mutate.bind(rpc),
  };
  return { client, send };
}
export function mountComponent(
  component: React.ReactNode,
  fixture: ReturnType<typeof rpcFixture>,
  capabilities: Capabilities = { storage: true },
) {
  render(
    <PersonaProvider
      client={fixture.client}
      capabilities={capabilities}
      openAgent={vi.fn()}
      serverId="host1"
    >
      {component}
    </PersonaProvider>,
  );
}
