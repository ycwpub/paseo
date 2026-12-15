import os from "node:os";
import path from "node:path";

/** Independent of Paseo's application, daemon home and Node runtime. */
export function gatewayDirectory(userHome = os.homedir()) {
  if (process.platform === "linux") {
    const dataHome = process.env.XDG_DATA_HOME ?? path.join(userHome, ".local", "share");
    return path.join(dataHome, "ModelGateways", "local");
  }
  return path.join(userHome, "Library", "Application Support", "ModelGateways", "local");
}
export function gatewayLabel() {
  return "local.modelgateways.litellm";
}
export function gatewayAlias(providerId: string, endpoint: string) {
  return providerId + "/" + endpoint;
}
