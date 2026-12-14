import type { MutableDaemonConfig, MutableDaemonConfigPatch } from "@getpaseo/protocol/messages";
import type { ProviderProfileModel } from "@getpaseo/protocol/provider-config";
import type { ProviderNativeSyncSupport } from "@getpaseo/protocol/provider-model-management";

type ProviderConfig = MutableDaemonConfig["providers"][string];

function requireManagement(supported: boolean): void {
  if (!supported) throw new Error("Update the host to manage providers and models.");
}

export function buildModelRenamePatch(
  provider: string,
  modelId: string,
  label: string,
  supported: boolean,
): MutableDaemonConfigPatch {
  requireManagement(supported);
  const trimmedLabel = label.trim();
  if (!trimmedLabel) throw new Error("Model label must not be empty.");
  return { providers: { [provider]: { modelLabels: { [modelId]: trimmedLabel } } } };
}

export function buildModelExclusionPatch(
  provider: string,
  modelId: string,
  _current: ProviderConfig | undefined,
  supported: boolean,
): MutableDaemonConfigPatch {
  requireManagement(supported);
  return {
    providers: {
      [provider]: {
        addExcludedModels: [modelId],
      },
    },
  };
}

export function buildModelReaddPatch(
  provider: string,
  model: ProviderProfileModel,
  _current: ProviderConfig | undefined,
  supported: boolean,
): MutableDaemonConfigPatch {
  requireManagement(supported);
  return {
    providers: {
      [provider]: {
        removeExcludedModels: [model.id],
        addAdditionalModels: [model],
      },
    },
  };
}

export function buildProviderExclusionPatch(
  provider: string,
  supported: boolean,
): MutableDaemonConfigPatch {
  requireManagement(supported);
  return { providers: { [provider]: { excluded: true } } };
}

export function getOrdinaryProviderNativeSyncSupport(
  source: "builtin" | "custom" | undefined,
): ProviderNativeSyncSupport {
  return {
    status: "unsupported",
    source: source ?? "unknown",
    reason:
      "Ordinary provider native synchronization is unavailable. Changes are saved only in Paseo.",
  };
}
