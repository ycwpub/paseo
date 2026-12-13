import { z } from "zod";
import * as wire from "../../../../protocol/src/extension-compatibility.js";
import { validatePersonaView } from "./persona.js";
export const personaCapabilitySchemas = {
  "secrets.describe": [
    wire.PersonaProtocolSecretsDescribeParamsSchema,
    wire.PersonaProtocolSecretsDescribeResultSchema,
  ],
  "secrets.resolve": [
    wire.PersonaProtocolSecretsResolveParamsSchema,
    wire.PersonaProtocolSecretsResolveResultSchema,
  ],
  "cloud.instances": [
    wire.PersonaCloudCloudInstancesParamsSchema,
    wire.PersonaCloudCloudInstanceListSchema,
  ],
  "cloud.instance": [
    wire.PersonaCloudCloudInstanceParamsSchema,
    wire.PersonaCloudCloudInstanceSchema,
  ],
  "cloud.action": [
    wire.PersonaCloudCloudActionParamsSchema,
    wire.PersonaCloudCloudActionResultSchema,
  ],
  "cloud.snapshots": [
    wire.PersonaCloudCloudSnapshotsParamsSchema,
    wire.PersonaCloudCloudSnapshotListSchema,
  ],
  "offload.inventory": [
    wire.PersonaOffloadOffloadInventoryParamsSchema,
    wire.PersonaOffloadOffloadInventorySchema,
  ],
  "offload.run": [
    wire.PersonaOffloadOffloadRunParamsSchema,
    wire.PersonaOffloadOffloadRunResultSchema,
  ],
  "offload.job": [wire.PersonaOffloadOffloadJobParamsSchema, wire.PersonaOffloadOffloadJobSchema],
  "code_intel.status": [
    wire.PersonaCode_intelligenceCodeIntelStatusParamsSchema,
    wire.PersonaCode_intelligenceCodeIntelStatusResultSchema,
  ],
  "code_intel.definition": [
    wire.PersonaCode_intelligenceCodeIntelPositionParamsSchema,
    wire.PersonaCode_intelligenceCodeIntelLocationsResultSchema,
  ],
  "code_intel.implementation": [
    wire.PersonaCode_intelligenceCodeIntelPositionParamsSchema,
    wire.PersonaCode_intelligenceCodeIntelLocationsResultSchema,
  ],
  "code_intel.references": [
    wire.PersonaCode_intelligenceCodeIntelPositionParamsSchema,
    wire.PersonaCode_intelligenceCodeIntelLocationsResultSchema,
  ],
  "code_intel.hover": [
    wire.PersonaCode_intelligenceCodeIntelPositionParamsSchema,
    wire.PersonaCode_intelligenceCodeIntelHoverResultSchema,
  ],
  "code_intel.symbols": [
    wire.PersonaCode_intelligenceCodeIntelFileParamsSchema,
    wire.PersonaCode_intelligenceCodeIntelSymbolsResultSchema,
  ],
  "shortcut.run": [wire.PersonaShortcutRunSchema, wire.PersonaShortcutResultSchema],
  "ui.render": [wire.PersonaUIParamsSchema, wire.PersonaViewSchema],
} as const;
export type PersonaCapabilityMethod = keyof typeof personaCapabilitySchemas;
export type PersonaCapabilityParams<M extends PersonaCapabilityMethod> = z.infer<
  (typeof personaCapabilitySchemas)[M][0]
>;
export type PersonaCapabilityResult<M extends PersonaCapabilityMethod> = z.infer<
  (typeof personaCapabilitySchemas)[M][1]
>;

/** Both forward and reverse adapters can use this boundary; authority remains the caller's. */
export async function callPersonaCapability<M extends PersonaCapabilityMethod>(
  method: M,
  input: PersonaCapabilityParams<M>,
  invoke: (method: M, params: PersonaCapabilityParams<M>) => Promise<unknown>,
): Promise<PersonaCapabilityResult<M>> {
  wire.assertBoundedJson(input);
  const schemas = personaCapabilitySchemas[method];
  const params = schemas[0].parse(input) as PersonaCapabilityParams<M>;
  const result = await invoke(method, params);
  wire.assertBoundedJson(result);
  if (method === "ui.render") validatePersonaView(result);
  return schemas[1].parse(result) as PersonaCapabilityResult<M>;
}
export function validatePersonaShortcut(
  manifest: wire.PersonaManifestManifest,
  id: string,
  values: Record<string, string>,
) {
  const shortcut = manifest.contributes?.shortcuts?.find((s) => s.id === id);
  if (!shortcut) throw new Error("Shortcut contribution denied");
  const params = shortcut.params ?? [];
  if (
    new Set(params.map((p) => p.name)).size !== params.length ||
    Object.keys(values).some((k) => !params.some((p) => p.name === k))
  )
    throw new Error("Shortcut values denied");
  for (const p of params) {
    const value = values[p.name];
    if (value === undefined) {
      if (p.required) throw new Error("Required shortcut value missing");
      continue;
    }
    if (
      value.length > 4096 ||
      (p.kind === "number" && (!value.trim() || !Number.isFinite(Number(value)))) ||
      (p.kind === "toggle" && !["true", "false"].includes(value)) ||
      (p.kind === "choice" && !p.choices?.some((c) => c.value === value))
    )
      throw new Error("Shortcut value kind denied");
  }
}
export function personaWidget(
  manifest: wire.PersonaManifestManifest,
  id: string,
  family: wire.PersonaViewWidgetFamily,
) {
  const widget = manifest.contributes?.ui?.find((u) => u.id === id && u.placement === "widget");
  if (!widget || !widget.families?.includes(family)) throw new Error("Widget family denied");
  return {
    contribution: id,
    state: "",
    placement: "widget" as const,
    size: family,
    ui_version: 15,
  };
}
