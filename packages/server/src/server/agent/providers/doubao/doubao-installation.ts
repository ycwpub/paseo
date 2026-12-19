import type { ProviderUpdateCheck } from "@getpaseo/plugin/server/provider";
import type { AgentClientInstallation } from "../../agent-sdk-types.js";
import type { ProviderRuntimeSettings } from "../../provider-launch-config.js";
import { createCliInstallation } from "../cli-installation.js";
import {
  compareWithLatestRelease,
  fetchReleaseField,
  type LatestReleaseLookup,
} from "../release-check.js";

const DOUBAO_REGISTRY_LATEST_URL = "https://bnpm.byted.org/@bytedance-dev/doubao-cli/latest";
const DOUBAO_VERSION_PATTERN = /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u;

/** Asks bnpm, the same registry `doubao update` installs from. */
export const lookupLatestDoubaoRelease: LatestReleaseLookup = async ({ signal }) => {
  return fetchReleaseField({
    url: DOUBAO_REGISTRY_LATEST_URL,
    field: "version",
    signal,
  });
};

/** Reads the version from `doubao --version`, which prints `doubao <version>`. */
export function parseDoubaoVersion(output: string): string | undefined {
  const first = output.split(/\r?\n/u)[0]?.trim();
  if (!first) return undefined;
  const labeled = /^doubao\s+(\S+)$/iu.exec(first);
  if (labeled?.[1]) return labeled[1];
  return DOUBAO_VERSION_PATTERN.test(first) ? first : undefined;
}

export function createDoubaoInstallation(
  runtimeSettings: ProviderRuntimeSettings | undefined,
  lookupLatestRelease: LatestReleaseLookup = lookupLatestDoubaoRelease,
): AgentClientInstallation {
  const installation = createCliInstallation({
    name: "Doubao",
    defaultBinary: "doubao",
    runtimeSettings,
    // Doubao CLI is installed from the internal npm registry, which has no public install page.
    installUrl: "",
    versionLabel: parseDoubaoVersion,
    checkForUpdates: async ({ cli, installedVersion, signal }): Promise<ProviderUpdateCheck> =>
      compareWithLatestRelease({
        installed: installedVersion,
        latest: await lookupLatestRelease({ executablePath: cli.command, signal }),
      }),
    update: {
      args: ["update"],
      successMessage:
        "Doubao CLI 已更新。新创建的 Agent 将使用新版本；正在运行的 Agent 重启后生效。",
    },
  });
  delete installation.installUrl;
  return installation;
}
