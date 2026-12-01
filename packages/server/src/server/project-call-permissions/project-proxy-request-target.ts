import { isIP } from "node:net";
import { canonicalProjectHttpHost } from "@getpaseo/protocol/project-http-url-identity";
import { readSandboxRequestTarget } from "./project-sandbox-runtime-adapter.js";

export class ProjectProxyRequestTargetError extends Error {
  public constructor(
    public readonly code: string,
    public readonly status: 400 | 421,
    public readonly destination?: string,
  ) {
    // Never include an untrusted path, query or header in the rejection text.
    super(code);
    this.name = "ProjectProxyRequestTargetError";
  }
}

export interface ProjectProxyAuthority {
  hostname: string;
  port: number;
  authority: string;
}

export interface ProjectProxyRequestTarget extends ProjectProxyAuthority {
  url: URL;
  rawTarget: string;
  normalizedTarget: string;
}

export function projectProxyUrlAuthority(url: URL): ProjectProxyAuthority {
  return {
    hostname: url.hostname.replace(/^\[|\]$/gu, ""),
    port: Number(url.port || (url.protocol === "https:" ? 443 : 80)),
    authority: url.host,
  };
}

export function projectProxyUrlRequestTarget(url: URL): string {
  return `${url.pathname}${url.search}${!url.search && url.href.endsWith("?") ? "?" : ""}`;
}

export function parseProjectProxyAuthority(
  authority: string,
  protocol: "http:" | "https:",
  requirePort = false,
): ProjectProxyAuthority & { url: URL } {
  const invalid = () => new ProjectProxyRequestTargetError("PROJECT_PROXY_INVALID_AUTHORITY", 400);
  if (!authority || /[\\/@?#%\s]/u.test(authority)) throw invalid();
  const match = authority.startsWith("[")
    ? /^\[([^\]]+)\](?::(\d+))?$/u.exec(authority)
    : /^([^:]+)(?::(\d+))?$/u.exec(authority);
  if (!match || (requirePort && !match[2])) throw invalid();
  if (authority.startsWith("[") && isIP(match[1]!) !== 6) throw invalid();
  if (match[2] && (Number(match[2]) < 1 || Number(match[2]) > 65_535)) throw invalid();
  let url: URL;
  try {
    url = new URL(`${protocol}//${authority}/`);
  } catch {
    throw invalid();
  }
  if (!url.hostname || url.username || url.password) throw invalid();
  const host = canonicalProjectHttpHost(url.hostname);
  if (!host) throw invalid();
  url.hostname = host;
  return { url, ...projectProxyUrlAuthority(url) };
}

export function parseProjectProxyRequestTarget(
  rawTarget: string,
  options: { origin?: string; enforcePath?: boolean } = {},
): ProjectProxyRequestTarget {
  let base: URL;
  let rawOriginForm: string;
  if (options.origin) {
    base = new URL(options.origin);
    rawOriginForm = rawTarget;
    if (!rawOriginForm.startsWith("/")) {
      throw new ProjectProxyRequestTargetError("PROJECT_PROXY_INVALID_TARGET", 400, base.origin);
    }
  } else {
    const match = /^(https?:)\/\/([^/?#]+)(.*)$/iu.exec(rawTarget);
    if (!match) throw new ProjectProxyRequestTargetError("PROJECT_PROXY_INVALID_TARGET", 400);
    base = parseProjectProxyAuthority(match[2]!, match[1]!.toLowerCase() as "http:" | "https:").url;
    rawOriginForm = match[3]!;
    if (!rawOriginForm || rawOriginForm.startsWith("?")) rawOriginForm = `/${rawOriginForm}`;
  }
  const reject = (code: string) => {
    throw new ProjectProxyRequestTargetError(code, 400, base.origin);
  };
  if (/[\p{Cc}\s#]/u.test(rawOriginForm) || /%(?![0-9a-f]{2})/iu.test(rawOriginForm)) {
    reject("PROJECT_PROXY_INVALID_TARGET");
  }
  const rawPath = rawOriginForm.split("?")[0]!;
  // One ASCII projection catches split escapes (%25%32%66 -> %2f), without changing
  // the authorized/forwarded URL or decoding queries. Never recursively decode a path.
  const projectedPath = options.enforcePath
    ? rawPath.replace(/%([0-9a-f]{2})/giu, (_escape, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16)),
      )
    : rawPath;
  if (
    options.enforcePath &&
    (/;/u.test(rawPath) ||
      /%(?:2f|5c|3b)/iu.test(rawPath) ||
      /%(?:25)*(?:2f|5c|2e|3b|%[0-9a-f]{2})/iu.test(projectedPath))
  ) {
    reject("PROJECT_PROXY_AMBIGUOUS_PATH");
  }
  const parsed = readSandboxRequestTarget(rawOriginForm, options.enforcePath === true);
  if (parsed.refusal || parsed.forwarded === undefined) {
    reject(parsed.ambiguous ? "PROJECT_PROXY_AMBIGUOUS_PATH" : "PROJECT_PROXY_INVALID_TARGET");
  }
  // Concatenate a fixed authority: // at the beginning of a path is never a new host.
  const url = new URL(`${base.origin}${parsed.forwarded}`);
  if (url.origin !== base.origin) reject("PROJECT_PROXY_INVALID_TARGET");
  return {
    url,
    ...projectProxyUrlAuthority(url),
    rawTarget,
    normalizedTarget: projectProxyUrlRequestTarget(url),
  };
}

export function validateProjectProxyHost(hosts: string[], target: ProjectProxyRequestTarget): void {
  if (hosts.length !== 1) {
    throw new ProjectProxyRequestTargetError("PROJECT_PROXY_INVALID_HOST", 400, target.url.origin);
  }
  let host: ProjectProxyAuthority;
  try {
    host = parseProjectProxyAuthority(hosts[0]!, target.url.protocol as "http:" | "https:");
  } catch {
    throw new ProjectProxyRequestTargetError("PROJECT_PROXY_INVALID_HOST", 400, target.url.origin);
  }
  if (host.hostname !== target.hostname || host.port !== target.port) {
    throw new ProjectProxyRequestTargetError("PROJECT_PROXY_HOST_MISMATCH", 421, target.url.origin);
  }
}
