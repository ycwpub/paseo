import type { ExtensionContext } from "./authority.js";
import { personaCapabilitySchemas } from "./capabilities.js";

export type HostMethod = (
  context: ExtensionContext,
  params: unknown,
  signal: AbortSignal,
) => Promise<unknown>;

/** Only Persona-typed capability methods may be installed as production host services. */
export const HOST_METHOD_WHITELIST: ReadonlySet<string> = new Set(
  Object.keys(personaCapabilitySchemas).filter((method) => method !== "ui.render"),
);

export class HostMethodRegistry {
  private readonly methods = new Map<string, HostMethod>();
  register(method: string, impl: HostMethod): this {
    if (!HOST_METHOD_WHITELIST.has(method)) throw new Error("Host method not whitelisted");
    if (this.methods.has(method)) throw new Error("Duplicate host method");
    this.methods.set(method, impl);
    return this;
  }
  build(): Record<string, HostMethod> {
    return Object.fromEntries(this.methods);
  }
}

export interface PersonaHostServicePorts {
  secrets?: { describe: HostMethod; resolve: HostMethod };
  cloud?: {
    instances: HostMethod;
    instance: HostMethod;
    action: HostMethod;
    snapshots: HostMethod;
  };
  offload?: { inventory: HostMethod; run: HostMethod; job: HostMethod };
  codeIntelligence?: {
    status: HostMethod;
    definition: HostMethod;
    implementation: HostMethod;
    references: HostMethod;
    hover: HostMethod;
    symbols: HostMethod;
  };
  shortcut?: { run: HostMethod };
}

/** Routes typed secret/cloud/offload/code-intel/shortcut capabilities to injected host services. */
export function createPersonaHostMethods(
  ports: PersonaHostServicePorts,
): Record<string, HostMethod> {
  const registry = new HostMethodRegistry();
  if (ports.secrets) {
    registry.register("secrets.describe", ports.secrets.describe);
    registry.register("secrets.resolve", ports.secrets.resolve);
  }
  if (ports.cloud) {
    registry.register("cloud.instances", ports.cloud.instances);
    registry.register("cloud.instance", ports.cloud.instance);
    registry.register("cloud.action", ports.cloud.action);
    registry.register("cloud.snapshots", ports.cloud.snapshots);
  }
  if (ports.offload) {
    registry.register("offload.inventory", ports.offload.inventory);
    registry.register("offload.run", ports.offload.run);
    registry.register("offload.job", ports.offload.job);
  }
  if (ports.codeIntelligence) {
    registry.register("code_intel.status", ports.codeIntelligence.status);
    registry.register("code_intel.definition", ports.codeIntelligence.definition);
    registry.register("code_intel.implementation", ports.codeIntelligence.implementation);
    registry.register("code_intel.references", ports.codeIntelligence.references);
    registry.register("code_intel.hover", ports.codeIntelligence.hover);
    registry.register("code_intel.symbols", ports.codeIntelligence.symbols);
  }
  if (ports.shortcut) registry.register("shortcut.run", ports.shortcut.run);
  return registry.build();
}
