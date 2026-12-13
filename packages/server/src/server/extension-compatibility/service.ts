import { z } from "zod";
import {
  ExtensionViewSchema,
  ExtensionManifestSchema,
  PersonaManifestSchema,
  assertBoundedJson,
  type ExtensionManifest,
  type PersonaManifestManifest,
} from "../../../../protocol/src/extension-compatibility.js";
import {
  ExtensionAuthority,
  type FileGrant,
  type NetworkGrant,
  type ExtensionContext,
} from "./authority.js";
import { ExtensionProcess } from "./process.js";
import { validatePersonaView } from "./persona.js";
import {
  personaCapabilitySchemas,
  callPersonaCapability,
  type PersonaCapabilityMethod,
} from "./capabilities.js";
export { ExtensionMarket, ExtensionSchemaModule } from "./market.js";
export { ExtensionAuthority } from "./authority.js";
export { ExtensionProcess } from "./process.js";
export { BrowserCompatibilityService, BrowserSchemaModule } from "./browser.js";
export { renderExtensionView } from "./view-renderer.js";

export class ExtensionCompatibilityService {
  readonly authority = new ExtensionAuthority();
  private readonly runs = new Map<
    string,
    {
      host: ExtensionProcess;
      token: string;
      manifest: ExtensionManifest;
      principal: string;
      persona?: PersonaManifestManifest;
    }
  >();
  constructor(
    private readonly hostMethods: Record<
      string,
      (context: ExtensionContext, params: unknown, signal: AbortSignal) => Promise<unknown>
    > = {},
  ) {}
  async start(input: {
    runId: string;
    principal: string;
    manifest: ExtensionManifest;
    executable: string;
    args: string[];
    packageRoot: string;
    files: FileGrant[];
    network: NetworkGrant[];
    persona?: PersonaManifestManifest;
    config?: unknown;
    prepare?: () => Promise<{ dispose: () => Promise<void> }>;
  }): Promise<void> {
    if (this.runs.size >= 128 || this.runs.has(input.runId))
      throw new Error("Extension run capacity/identity");
    const manifest = ExtensionManifestSchema.parse(input.manifest);
    const persona = input.persona ? PersonaManifestSchema.parse(input.persona) : undefined;
    if (persona && (persona.id !== manifest.id || persona.version !== manifest.version))
      throw new Error("Persona startup identity mismatch");
    let host: ExtensionProcess;
    const abort = new AbortController();
    const token = await this.authority.issue({
      ...input,
      manifest,
      onRevoke: () => {
        abort.abort();
        if (host) void host.close();
      },
    });
    if (this.runs.size >= 128 || this.runs.has(input.runId)) {
      this.authority.revoke(token);
      throw new Error("Extension run capacity/identity changed during grant");
    }
    host = new ExtensionProcess({
      manifest,
      executable: input.executable,
      args: input.args,
      readPaths: [input.packageRoot],
      dialect: input.persona ? "persona" : "jsonrpc",
      initialize: { config: input.config },
      prepare: input.prepare,
      broker: async (method, params) => {
        const call = z
          .object({
            contribution: z.string().max(130),
            method: z.string().max(100).optional(),
            path: z.string().max(4096).optional(),
            text: z
              .string()
              .max(1024 * 1024)
              .optional(),
            url: z.string().max(2048).optional(),
            verb: z.enum(["GET", "POST"]).optional(),
            params: z.unknown().optional(),
          })
          .strict()
          .parse(params);
        const context = {
          token,
          runId: input.runId,
          principal: input.principal,
          contribution: call.contribution,
        };
        this.authority.check(context);
        host.assertContribution(call.contribution);
        if (method === "host.file_read" && call.path)
          return this.authority.read(context, call.path);
        if (method === "host.file_write" && call.path && call.text !== undefined) {
          await this.authority.write(context, call.path, call.text);
          return null;
        }
        if (method === "host.fetch" && call.url && call.verb)
          return this.authority.fetch(context, call.url, call.verb, call.text);
        if (method === "host.call" && call.method && Object.hasOwn(this.hostMethods, call.method)) {
          this.authority.check(context, call.method);
          assertBoundedJson(call.params ?? null);
          const invoke = async (_method: string, payload: unknown) =>
            this.hostMethods[call.method!]!(context, payload, abort.signal);
          let result: unknown;
          if (persona && Object.hasOwn(personaCapabilitySchemas, call.method)) {
            if (!call.params || typeof call.params !== "object" || Array.isArray(call.params))
              throw new Error("Persona host parameters must be an object");
            const contribution = call.contribution.slice(call.contribution.indexOf(":") + 1);
            const capabilityMethod = call.method as PersonaCapabilityMethod;
            const typed = personaCapabilitySchemas[capabilityMethod][0].parse({
              ...call.params,
              contribution,
            });
            result = await callPersonaCapability(capabilityMethod, typed, invoke);
          } else result = await invoke(call.method, call.params ?? null);
          this.authority.check(context);
          assertBoundedJson(result);
          return result;
        }
        throw new Error("Host operation denied");
      },
    });
    this.runs.set(input.runId, {
      host,
      token,
      manifest,
      principal: input.principal,
      persona,
    });
    try {
      await host.start();
    } catch (error) {
      abort.abort();
      await this.stop(input.runId, input.principal);
      throw error;
    }
  }
  async call(
    runId: string,
    principal: string,
    contribution: string,
    method: string,
    params: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const run = this.runs.get(runId);
    if (!run || run.principal !== principal) throw new Error("Extension run principal denied");
    this.authority.check({ token: run.token, principal, runId, contribution }, method);
    run.host.assertContribution(contribution);
    const personaId = contribution.slice(contribution.indexOf(":") + 1);
    let request: unknown = { contribution, params };
    if (run.persona) {
      if (!params || typeof params !== "object" || Array.isArray(params))
        throw new Error("Persona parameters must be an object");
      request = { ...params, contribution: personaId };
      if (Object.hasOwn(personaCapabilitySchemas, method))
        personaCapabilitySchemas[method as keyof typeof personaCapabilitySchemas][0].parse(request);
    }
    const result = await run.host.call(method, request, signal);
    this.authority.check({ token: run.token, principal, runId, contribution });
    run.host.assertContribution(contribution);
    if (run.persona && method === "ui.render") return validatePersonaView(result);
    if (run.persona && Object.hasOwn(personaCapabilitySchemas, method))
      return personaCapabilitySchemas[method as keyof typeof personaCapabilitySchemas][1].parse(
        result,
      );
    if (method === "ui.view") {
      const view = ExtensionViewSchema.parse(result);
      const stack = [view];
      while (stack.length) {
        const node = stack.pop()!;
        if (node.action)
          this.authority.check(
            {
              token: run.token,
              principal,
              runId,
              contribution: node.action.contribution,
            },
            node.action.method,
          );
        stack.push(...(node.children ?? []));
      }
      return view;
    }
    return result;
  }
  async stop(runId: string, principal: string): Promise<void> {
    const run = this.runs.get(runId);
    if (!run) return;
    if (run.principal !== principal) throw new Error("Run principal denied");
    this.runs.delete(runId);
    this.authority.revoke(run.token);
    await run.host.close();
  }
  async close(): Promise<void> {
    for (const [id, run] of this.runs) await this.stop(id, run.principal);
    await this.authority.close();
  }
}
