import { cancel, confirm, intro, isCancel, log, note, outro } from "@clack/prompts";
import { Command, Option } from "commander";
import path from "node:path";
import {
  readPersistedConfig as loadPersistedConfig,
  savePersistedConfig,
  type PersistedConfig,
} from "@getpaseo/server";
import { readDaemonInstance, waitForDaemonReady } from "@getpaseo/server/daemon-control";
import { addLocalDaemonOptions, withGlobalOptions } from "../utils/command-options.js";
import type { CommandOptions } from "../output/index.js";
import { launchLocalDaemon, parseTimeoutMs } from "./daemon/local-daemon.js";
import { connectToDaemon } from "../utils/client.js";
import { formatPairingOfferText } from "./daemon/pairing-offer-output.js";
import {
  confirmRelayPairing,
  printDirectConnectionGuidance,
  resolveLocalPairingOffer,
} from "./daemon/pair.js";

interface OnboardOptions extends CommandOptions {
  port?: string;
  listen?: string;
  relay?: boolean;
  mcp?: boolean;
  hostnames?: string;
  timeout?: string;
  voice?: "ask" | "enable" | "disable";
}

type RawOnboardOptions = OnboardOptions & { allowedHosts?: string };
class OnboardCancelledError extends Error {}

function renderNote(message: string, title: string): void {
  note(message, title, { format: (line: string) => line });
}

async function resolveVoiceSelection(mode: OnboardOptions["voice"]): Promise<boolean> {
  if (mode === "enable") return true;
  if (mode === "disable") return false;
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    log.message("Non-interactive terminal detected; voice setup defaults to disabled.");
    return false;
  }
  const answer = await confirm({
    message: "Enable voice features? (downloads local STT/TTS models in background)",
    active: "Yes",
    inactive: "No",
    initialValue: false,
  });
  if (isCancel(answer)) throw new OnboardCancelledError("Onboarding cancelled by user.");
  return answer;
}

function printNextSteps(pairingUrl: string | null, home: string, richUi: boolean): void {
  const next = [
    pairingUrl
      ? "1. Open Paseo and scan the QR code above, or paste the pairing link."
      : "1. Open Paseo and connect to your daemon.",
    "2. Web app: https://app.paseo.sh",
    "3. Desktop app: https://github.com/getpaseo/paseo/releases/latest",
    "4. Docs: https://paseo.sh/docs",
    `5. Example: paseo run --home ${JSON.stringify(home)} --output-schema schema.json "extract fields"`,
  ].join("\n");
  const quick = [
    "1. paseo --help",
    `2. paseo ls --home ${JSON.stringify(home)}`,
    `3. paseo run --home ${JSON.stringify(home)} "your prompt"`,
    `4. paseo status --home ${JSON.stringify(home)}`,
    `5. Daemon logs: ${path.join(home, "daemon.log")}`,
  ].join("\n");
  if (richUi) {
    renderNote(next, "Next steps");
    renderNote(quick, "CLI quick reference");
  } else {
    console.log(`\nNext steps:\n${next}\n\nCLI quick reference:\n${quick}`);
  }
}

export function onboardCommand(): Command {
  return addLocalDaemonOptions(new Command("onboard"))
    .description("Run first-time setup, start daemon, and print pairing instructions")
    .option("--listen <listen>", "Listen target (host:port, port, or unix socket path)")
    .option("--port <port>", "Port to listen on (default: 6767)")
    .option("--relay", "Enable relay connection without prompting")
    .option("--no-relay", "Disable relay connection")
    .option("--no-mcp", "Disable the Agent MCP HTTP endpoint")
    .option("--hostnames <hosts>", 'Daemon hostnames (comma-separated or "true" for any)')
    .addOption(new Option("--allowed-hosts <hosts>").hideHelp())
    .option("--timeout <seconds>", "Max time to wait for daemon readiness (default: 600)")
    .option("--voice <mode>", "Voice setup mode: ask, enable, disable", "ask")
    .action(
      withGlobalOptions(async (options: RawOnboardOptions, command: Command) => {
        await runOnboard({
          ...options,
          mcp: command.getOptionValueSource("mcp") === "cli" ? options.mcp : undefined,
          hostnames: options.hostnames ?? options.allowedHosts,
        });
      }),
    );
}

async function resolveAndPersistVoice(home: string, options: OnboardOptions): Promise<boolean> {
  const persisted = loadPersistedConfig(home, { defaultsIfMissing: true });
  const saved = persisted.features?.voiceMode?.enabled ?? persisted.features?.dictation?.enabled;
  const shouldPrompt = options.voice === "ask" || options.voice === undefined;
  let enabled: boolean;
  try {
    enabled =
      shouldPrompt && typeof saved === "boolean"
        ? saved
        : await resolveVoiceSelection(options.voice);
  } catch (error) {
    if (error instanceof OnboardCancelledError) {
      cancel("Onboarding cancelled.");
      process.exit(0);
    }
    throw error;
  }
  if (shouldPrompt && typeof saved === "boolean")
    log.message(`Using saved voice setup from config (${enabled ? "enabled" : "disabled"}).`);
  savePersistedConfig(home, {
    ...persisted,
    features: {
      ...persisted.features,
      dictation: { ...persisted.features?.dictation, enabled },
      voiceMode: { ...persisted.features?.voiceMode, enabled },
    },
  });
  return enabled;
}

function persistSetupChoices(home: string, options: OnboardOptions): void {
  const persisted: PersistedConfig = loadPersistedConfig(home, { defaultsIfMissing: true });
  if (options.listen || options.port)
    persisted.daemon = {
      ...persisted.daemon,
      listen: options.listen ?? `127.0.0.1:${options.port}`,
    };
  if (options.relay !== undefined)
    persisted.daemon = {
      ...persisted.daemon,
      relay: { ...persisted.daemon?.relay, enabled: options.relay },
    };
  if (options.mcp !== undefined)
    persisted.daemon = {
      ...persisted.daemon,
      mcp: { ...persisted.daemon?.mcp, enabled: options.mcp },
    };
  if (options.hostnames)
    persisted.daemon = {
      ...persisted.daemon,
      hostnames:
        options.hostnames.trim().toLowerCase() === "true"
          ? true
          : options.hostnames
              .split(",")
              .map((host) => host.trim())
              .filter(Boolean),
    };
  savePersistedConfig(home, persisted);
}

export async function runOnboard(options: OnboardOptions): Promise<void> {
  const richUi = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  if (richUi) intro("Welcome to Paseo");
  if (options.listen && options.port) {
    cancel("Cannot use --listen and --port together");
    process.exit(1);
  }
  const timeoutMs = parseTimeoutMs(options.timeout);
  if (options.daemonTarget.kind !== "instance") throw new Error("Onboarding requires a local home");
  const home = options.daemonTarget.home;
  const running = await readDaemonInstance(home);
  persistSetupChoices(home, options);
  if (richUi) renderNote(home, "Paseo home");
  const voice = await resolveAndPersistVoice(home, options);
  log.message(
    voice
      ? "Voice features enabled. Local speech models will be downloaded automatically if missing."
      : "Voice features disabled. Local speech models will not be downloaded.",
  );
  if (running) {
    log.message(`Daemon already running (PID ${running.pid}); retaining its supervisor.`);
    const client = await connectToDaemon({ target: options.daemonTarget, timeout: timeoutMs });
    try {
      log.message(JSON.stringify(await client.reloadDaemonConfig()));
    } finally {
      await client.close();
    }
  } else {
    await launchLocalDaemon({ home, timeoutMs });
  }
  const ready = await waitForDaemonReady(home, { timeoutMs });
  log.message(`Daemon ready on ${ready.listen}`);
  if (options.relay === false) {
    log.message("Relay pairing skipped because --no-relay was provided.");
    printNextSteps(null, home, richUi);
    if (richUi) outro("Paseo daemon is running.");
    return;
  }
  let pairing = await resolveLocalPairingOffer({
    paseoHome: home,
    enableRelay: options.relay === true,
  });
  if (!pairing.relayEnabled) {
    const enable = richUi ? await confirmRelayPairing() : false;
    if (!enable) {
      printDirectConnectionGuidance();
      printNextSteps(null, home, richUi);
      if (richUi) outro("Paseo daemon is running.");
      return;
    }
    pairing = await resolveLocalPairingOffer({ paseoHome: home, enableRelay: true });
    log.success("Relay enabled");
  }
  if (!pairing.url) {
    log.warn("Relay pairing URL is unavailable for this daemon configuration.");
    printNextSteps(null, home, richUi);
    if (richUi) outro("Paseo daemon is running.");
    return;
  }
  process.stdout.write(formatPairingOfferText(pairing));
  printNextSteps(pairing.url, home, richUi);
  if (richUi) outro("Paseo is ready!");
}
