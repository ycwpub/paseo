import {
  detectDebianExternalProxyCapability,
  type DetectDebianExternalProxyCapabilityOptions,
} from "./debian-external-proxy-platform.js";
import {
  LinuxProjectNetworkIsolationAdapter,
  type LinuxProjectNetworkIsolationAdapterOptions,
} from "./linux-project-network-isolation-adapter.js";
import { MacProjectNetworkIsolationAdapter } from "./mac-project-network-isolation-adapter.js";
import {
  inspectMacSeatbeltCapability,
  type MacSeatbeltCapability,
} from "./mac-seatbelt-capability.js";
import type { ProjectNetworkIsolationAdapter } from "./project-network-enforcer.js";

export async function detectProjectExternalProxyCapability(
  options: DetectDebianExternalProxyCapabilityOptions & {
    inspectMac?: typeof inspectMacSeatbeltCapability;
  } = {},
): Promise<MacSeatbeltCapability> {
  if ((options.platform ?? process.platform) === "darwin") {
    return (options.inspectMac ?? inspectMacSeatbeltCapability)();
  }
  return detectDebianExternalProxyCapability(options);
}

export function createProjectNetworkIsolationAdapter(
  options: LinuxProjectNetworkIsolationAdapterOptions,
): ProjectNetworkIsolationAdapter {
  return (options.platform ?? process.platform) === "darwin"
    ? new MacProjectNetworkIsolationAdapter(options)
    : new LinuxProjectNetworkIsolationAdapter(options);
}
