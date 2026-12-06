import { confirm, isCancel, log } from "@clack/prompts";
import { Command } from "commander";
import chalk from "chalk";
import {
  generateLocalPairingOffer,
  getOrCreateServerId,
  readPersistedConfig,
  savePersistedConfig,
  resolveConfigFromPersisted,
  resolvePaseoHome,
} from "@getpaseo/server";
import { tryConnectToDaemon } from "../../utils/client.js";
import { readDaemonInstance } from "@getpaseo/server/daemon-control";
import { addLocalDaemonOptions, withGlobalOptions } from "../../utils/command-options.js";
import { addJsonOption } from "../../utils/command-options.js";
import {
  formatPairingOfferJson,
  formatPairingOfferText,
  type PairingOffer,
} from "./pairing-offer-output.js";
import { getCompleteDaemonPairingOffer } from "./pairing-offer-reconcile.js";

export type { PairingOffer } from "./pairing-offer-output.js";

interface PairOptions {
  home?: string;
  json?: boolean;
  relay?: boolean;
}

export interface PairCommandDependencies {
  resolveOffer: typeof resolveLocalPairingOffer;
  confirmRelay: typeof confirmRelayPairing;
  printDirectGuidance: typeof printDirectConnectionGuidance;
  isInteractive: () => boolean;
  output: PairCommandOutput;
}

export interface PairCommandOutput {
  columns: number | undefined;
  writeStdout(message: string): void;
  writeStderr(message: string): void;
  setExitCode(code: number): void;
  success(message: string): void;
}

const PAIRING_DAEMON_RPC_TIMEOUT_MS = 10_000;
const RELAY_DOCS_URL = "https://paseo.sh/docs/security";

function createProcessOutput(): PairCommandOutput {
  return {
    columns: process.stdout.columns,
    writeStdout(message) {
      process.stdout.write(message);
    },
    writeStderr(message) {
      process.stderr.write(message);
    },
    setExitCode(code) {
      process.exitCode = code;
    },
    success(message) {
      log.success(message);
    },
  };
}

export function pairCommand(): Command {
  return addJsonOption(
    addLocalDaemonOptions(
      new Command("pair").description("Print the daemon pairing QR code and link"),
    ),
  )
    .option("--relay", "Enable relay without prompting")
    .action(
      withGlobalOptions(async (options, _command: Command) => {
        if (options.daemonTarget.kind !== "instance")
          throw new Error("Pairing requires a local home");
        await runPairCommand({ ...options, home: options.daemonTarget.home });
      }),
    );
}

export async function resolveLocalPairingOffer(options: {
  paseoHome: string;
  enableRelay?: boolean;
}): Promise<PairingOffer> {
  const instance = await readDaemonInstance(options.paseoHome);
  const daemonOffer = instance?.listen
    ? await resolveDaemonPairingOffer(
        options.paseoHome,
        getOrCreateServerId(options.paseoHome),
        options.enableRelay,
      )
    : null;
  if (daemonOffer) return daemonOffer;

  if (instance) {
    throw new Error(
      "The running daemon did not provide a pairing offer. Check daemon connectivity or update the daemon.",
    );
  }

  const persisted = readPersistedConfig(options.paseoHome);
  let config = resolveConfigFromPersisted(options.paseoHome, persisted, { env: {} });
  if (options.enableRelay && !config.relayEnabled) {
    const next = {
      ...persisted,
      daemon: {
        ...persisted.daemon,
        relay: { ...persisted.daemon?.relay, enabled: true },
      },
    };
    config = resolveConfigFromPersisted(options.paseoHome, next, { env: {} });
    if (!config.relayEndpoints?.length) {
      throw new Error("Configure a relay endpoint before enabling relay for pairing.");
    }
    savePersistedConfig(options.paseoHome, next);
  }

  return generateLocalPairingOffer({
    paseoHome: options.paseoHome,
    relayEnabled: config.relayEnabled,
    relayEndpoints: config.relayEndpoints,
    relayPairingBaseUrls: config.relayPairingBaseUrls,
    relayEndpoint: config.relayEndpoint,
    relayPublicEndpoint: config.relayPublicEndpoint,
    relayUseTls: config.relayUseTls,
    relayPublicUseTls: config.relayPublicUseTls,
    appBaseUrl: config.appBaseUrl,
    includeQr: true,
  });
}

async function resolveDaemonPairingOffer(
  home: string,
  expectedServerId: string,
  enableRelay: boolean | undefined,
): Promise<PairingOffer | null> {
  const client = await tryConnectToDaemon({
    target: { kind: "instance", home },
    timeout: PAIRING_DAEMON_RPC_TIMEOUT_MS,
  });
  if (!client) return null;

  try {
    const serverInfo = client.getLastServerInfoMessage();
    if (serverInfo?.serverId.trim() !== expectedServerId) {
      throw new Error(
        "The reachable daemon belongs to a different Paseo home. Check --home or the daemon listen configuration.",
      );
    }
    if (serverInfo?.features?.daemonStatusRpc !== true) {
      throw new Error("Update the Paseo daemon before pairing from this command.");
    }

    let offer = await client.getDaemonPairingOffer({
      timeout: PAIRING_DAEMON_RPC_TIMEOUT_MS,
    });
    if (!offer.relayEnabled && enableRelay) {
      if (serverInfo.features.relayConfig !== true) {
        throw new Error("Update the Paseo daemon before enabling relay from this command.");
      }
      await client.patchDaemonConfig({ relay: { enabled: true } });
      offer = await getCompleteDaemonPairingOffer(client, PAIRING_DAEMON_RPC_TIMEOUT_MS);
    }
    return {
      relayEnabled: offer.relayEnabled,
      url: offer.url || null,
      qr: offer.qr ?? null,
      offers: offer.offers,
    };
  } finally {
    await client.close().catch(() => undefined);
  }
}

export async function confirmRelayPairing(): Promise<boolean> {
  log.message("Your connection is end-to-end encrypted. Paseo cannot read your code or messages.");
  log.message(`Learn how it works: ${RELAY_DOCS_URL}`);
  const answer = await confirm({
    message: "Enable relay to pair a device?",
    initialValue: false,
  });
  return !isCancel(answer) && answer;
}

export function printDirectConnectionGuidance(): void {
  console.log("Daemon is running with relay off.");
  console.log(
    "To connect another device directly, use the daemon's TCP address over your LAN, Tailscale, or another VPN.",
  );
  console.log(`Learn more: ${RELAY_DOCS_URL}#direct-connections`);
}

export async function runPairCommand(
  options: PairOptions,
  dependencyOverrides: Partial<PairCommandDependencies> = {},
): Promise<void> {
  const dependencies: PairCommandDependencies = {
    resolveOffer: resolveLocalPairingOffer,
    confirmRelay: confirmRelayPairing,
    printDirectGuidance: printDirectConnectionGuidance,
    isInteractive: () => Boolean(process.stdin.isTTY && process.stdout.isTTY),
    output: createProcessOutput(),
    ...dependencyOverrides,
  };

  const paseoHome = resolvePaseoHome({
    ...process.env,
    PASEO_HOME: options.home ?? process.env.PASEO_HOME,
  });
  let pairing = await dependencies.resolveOffer({
    paseoHome,
    enableRelay: options.relay === true,
  });

  const canPrompt = dependencies.isInteractive() && options.json !== true;
  if (!pairing.relayEnabled && canPrompt) {
    const shouldEnable = await dependencies.confirmRelay();
    if (!shouldEnable) {
      dependencies.printDirectGuidance();
      dependencies.output.writeStderr(`${chalk.yellow("No pairing QR was created.")}\n`);
      dependencies.output.setExitCode(1);
      return;
    }
    pairing = await dependencies.resolveOffer({ paseoHome, enableRelay: true });
    dependencies.output.success("Relay enabled");
  }

  outputPairingResult(pairing, options, dependencies.output);
}

function outputPairingResult(
  pairing: PairingOffer,
  options: PairOptions,
  output: PairCommandOutput,
): void {
  if (!pairing.relayEnabled || !pairing.url) {
    if (options.json) {
      output.writeStderr(
        `${JSON.stringify({
          code: "RELAY_DISABLED",
          message: "Relay pairing is disabled for this daemon.",
          action: "Run paseo daemon pair --relay --json to enable it explicitly.",
        })}\n`,
      );
    } else {
      output.writeStderr(`${chalk.red("Relay pairing is disabled for this daemon.")}\n`);
      output.writeStderr(`${chalk.yellow("Run paseo daemon pair --relay to enable it.")}\n`);
    }
    output.setExitCode(1);
    return;
  }

  if (options.json) {
    output.writeStdout(`${formatPairingOfferJson(pairing)}\n`);
    return;
  }

  output.writeStdout(formatPairingOfferText(pairing));
}
