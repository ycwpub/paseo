import { hostname } from "node:os";
import { createLeanHostClient, parseHostTarget } from "@getpaseo/client/node/lean";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { HelloClientInfo, HelloClientPlatform } from "@getpaseo/protocol/daemon-clients";
import {
  waitForDaemonReady,
  resolvePaseoHome,
  type DaemonInstance,
  readLocalCredentialForTarget,
} from "@getpaseo/server/daemon-files";
import { describeDaemonTarget, type DaemonTarget } from "./daemon-target.js";
export type { DaemonTarget } from "./daemon-target.js";
import {
  buildDaemonWebSocketUrl,
  normalizeHostPort,
  parseConnectionUri,
} from "@getpaseo/protocol/daemon-endpoints";
import { getOrCreateCliClientId } from "./client-id.js";
import { resolveCliVersion } from "../version.js";

export interface ConnectOptions {
  target: DaemonTarget;
  timeout?: number;
  instance?: DaemonInstance;
  preferLocalCredential?: boolean;
}

export function resolveClientPaseoHome(
  target: DaemonTarget,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return target.kind === "instance" ? target.home : resolvePaseoHome(env);
}

export function defaultConnectTimeout(target: DaemonTarget, directTimeout = 15_000): number {
  if (target.kind === "endpoint") {
    const host = parseHostTarget(target.host);
    if (host.kind === "socket" && host.offer) return 90_000;
  }
  return directTimeout;
}

type TransportTarget =
  | { type: "tcp"; url: string }
  | { type: "ipc"; url: string; socketPath: string };

export function getDaemonHost(options: ConnectOptions): string {
  return describeDaemonTarget(options.target);
}

export function buildDaemonConnectionCommandError(options: ConnectOptions & { error: unknown }) {
  const error = options.error;
  let message = error instanceof Error ? error.message : String(error);
  if (error && typeof error === "object" && "message" in error) message = String(error.message);
  if (options.target.kind === "endpoint")
    message = message.replaceAll(options.target.host, describeDaemonTarget(options.target));
  let code = "DAEMON_UNREACHABLE";
  if (typeof error === "object" && error !== null && "code" in error) code = String(error.code);
  else if (message === "Password required") code = "AUTH_REQUIRED";
  else if (message === "Incorrect password") code = "AUTH_FAILED";
  return {
    code,
    message: message.startsWith("Cannot connect to daemon at ")
      ? message
      : `Cannot connect to daemon at ${describeDaemonTarget(options.target)}: ${message}`,
    details: describeConnectionRemedy(code, options.target, message),
  };
}

function describeConnectionRemedy(code: string, target: DaemonTarget, message: string): string {
  if (code === "AUTH_REQUIRED")
    return "The daemon requires a password. Set PASEO_PASSWORD and retry.";
  if (code === "AUTH_FAILED")
    return "The daemon rejected the password. Check PASEO_PASSWORD and retry.";
  if (target.kind === "instance")
    return `Start with: paseo daemon start --home ${JSON.stringify(target.home)}`;
  const tlsUrl =
    message === "Unexpected server response: 400" ? tlsUrlForBareHost(target.host.trim()) : null;
  if (tlsUrl)
    return `The endpoint returned HTTP 400 to a plaintext WebSocket request. If this endpoint uses TLS, use ${tlsUrl}.`;
  return "Check the selected endpoint and credentials. SSH transport does not install or start the daemon.";
}

function tlsUrlForBareHost(host: string): string | null {
  if (host.includes("://")) return null;
  try {
    const parsed = parseHostTarget(host);
    if (parsed.kind !== "socket" || parsed.offer || parsed.socketPath) return null;
    const url = new URL(parsed.url);
    const port = url.port || "80";
    url.protocol = "wss:";
    url.port = port;
    return url.toString();
  } catch {
    return null;
  }
}

export function normalizeDaemonHost(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("tcp://")) {
    try {
      const parsed = parseConnectionUri(trimmed);
      const endpoint = normalizeHostPort(
        parsed.isIpv6 ? `[${parsed.host}]:${parsed.port}` : `${parsed.host}:${parsed.port}`,
      );
      const query = new URLSearchParams();
      if (parsed.useTls) query.set("ssl", "true");
      if (parsed.password) query.set("password", parsed.password);
      const queryString = query.toString();
      return `tcp://${endpoint}${queryString ? `?${queryString}` : ""}`;
    } catch {
      return null;
    }
  }
  if (
    trimmed.startsWith("unix://") ||
    trimmed.startsWith("pipe://") ||
    trimmed.startsWith("\\\\.\\pipe\\")
  ) {
    return trimmed.startsWith("\\\\.\\pipe\\") ? `pipe://${trimmed}` : trimmed;
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("~")) return `unix://${trimmed}`;
  if (/^[A-Za-z]:[/\\]/.test(trimmed)) return null;
  if (/^\d+$/.test(trimmed)) return `127.0.0.1:${trimmed}`;
  return trimmed.includes(":") ? trimmed : null;
}

export function resolveDaemonTarget(host: string): TransportTarget {
  const trimmed = normalizeDaemonHost(host);
  if (!trimmed) throw new Error(`Invalid daemon target: ${host}`);
  if (trimmed.startsWith("unix://") || trimmed.startsWith("pipe://")) {
    const socketPath = trimmed.slice(trimmed.indexOf("://") + 3).trim();
    if (!socketPath) throw new Error("Invalid IPC daemon target: missing socket path");
    return {
      type: "ipc",
      url: trimmed.startsWith("unix://") ? `ws+unix://${socketPath}:/ws` : "ws://localhost/ws",
      socketPath,
    };
  }
  if (trimmed.startsWith("tcp://")) {
    const parsed = parseConnectionUri(trimmed);
    const endpoint = normalizeHostPort(
      parsed.isIpv6 ? `[${parsed.host}]:${parsed.port}` : `${parsed.host}:${parsed.port}`,
    );
    return { type: "tcp", url: buildDaemonWebSocketUrl(endpoint, { useTls: parsed.useTls }) };
  }
  return { type: "tcp", url: `ws://${trimmed}/ws` };
}

export function resolveDaemonPassword(host: string): string | undefined {
  const fromUri = parseHostTarget(host).password;
  if (fromUri) return fromUri;
  const fromEnv = process.env.PASEO_PASSWORD;
  return fromEnv && fromEnv.length > 0 ? fromEnv : undefined;
}

export function resolveDaemonCredential(
  host: string,
  home: string,
  options?: { preferLocalCredential?: boolean },
): { kind: "password"; password: string } | { kind: "localCredential"; token: string } | null {
  if (options?.preferLocalCredential) {
    const token = readLocalCredentialForTarget(home, host);
    if (token) return { kind: "localCredential", token };
    const password = resolveDaemonPassword(host);
    return password ? { kind: "password", password } : null;
  }
  const password = resolveDaemonPassword(host);
  if (password) return { kind: "password", password };
  const token = readLocalCredentialForTarget(home, host);
  return token ? { kind: "localCredential", token } : null;
}

function mapNodePlatform(platform: NodeJS.Platform): HelloClientPlatform {
  if (platform === "darwin") return "macos";
  if (platform === "linux") return "linux";
  if (platform === "win32") return "windows";
  return "unknown";
}

function resolveCliClientInfo(): HelloClientInfo {
  const name = hostname()
    .replace(/\.local$/i, "")
    .trim()
    .slice(0, 128);
  const osNames: Partial<Record<NodeJS.Platform, string>> = {
    darwin: "macOS",
    linux: "Linux",
    win32: "Windows",
  };
  const osName = osNames[process.platform];
  return {
    appKind: "cli",
    platform: mapNodePlatform(process.platform),
    ...(name ? { name } : {}),
    ...(osName ? { osName } : {}),
  };
}

async function connectSelectedDaemon(options: ConnectOptions): Promise<DaemonClient> {
  const timeout = options.timeout ?? defaultConnectTimeout(options.target);
  const host =
    options.target.kind === "endpoint"
      ? options.target.host
      : (
          await waitForDaemonReady(options.target.home, {
            timeoutMs: timeout,
            instance: options.instance,
          })
        ).listen;
  const home = resolveClientPaseoHome(options.target);
  const credential = resolveDaemonCredential(host, home, {
    preferLocalCredential: options.preferLocalCredential,
  });
  const client = createLeanHostClient(host, {
    clientId: await getOrCreateCliClientId(home),
    clientType: "cli",
    clientInfo: resolveCliClientInfo(),
    appVersion: resolveCliVersion(),
    ...(credential?.kind === "password" ? { password: credential.password } : {}),
    ...(credential?.kind === "localCredential"
      ? { localCredential: () => readLocalCredentialForTarget(home, host) ?? undefined }
      : {}),
    connectTimeoutMs: timeout,
    reconnect: { enabled: false },
  });
  try {
    await client.connect();
    return client as DaemonClient;
  } catch (error) {
    await client.close();
    throw error;
  }
}

export async function connectToDaemon(options: ConnectOptions): Promise<DaemonClient> {
  try {
    return await connectSelectedDaemon(options);
  } catch (error) {
    throw buildDaemonConnectionCommandError({ ...options, error });
  }
}

export async function tryConnectToDaemon(options: ConnectOptions): Promise<DaemonClient | null> {
  try {
    return await connectToDaemon(options);
  } catch {
    return null;
  }
}

interface AgentLike {
  id: string;
  title?: string | null;
}

const FULL_AGENT_UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function resolveAgentId(idOrName: string, agents: AgentLike[]): string | null {
  if (!idOrName || agents.length === 0) return null;
  const query = idOrName.toLowerCase();
  if (FULL_AGENT_UUID_PATTERN.test(idOrName))
    return agents.find((agent) => agent.id.toLowerCase() === query)?.id ?? null;
  const exactMatch = agents.find((agent) => agent.id === idOrName);
  if (exactMatch) return exactMatch.id;
  const prefixMatches = agents.filter((agent) => agent.id.toLowerCase().startsWith(query));
  if (prefixMatches.length === 1 && prefixMatches[0]) return prefixMatches[0].id;
  const titleMatches = agents.filter((agent) => agent.title?.toLowerCase() === query);
  if (titleMatches.length === 1 && titleMatches[0]) return titleMatches[0].id;
  const partialTitleMatches = agents.filter((agent) => agent.title?.toLowerCase().includes(query));
  if (partialTitleMatches.length === 1 && partialTitleMatches[0]) return partialTitleMatches[0].id;
  return prefixMatches[0]?.id ?? null;
}
