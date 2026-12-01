import { isIP } from "node:net";
import type {
  AuthorizeProjectCallInput,
  ProjectCallAuthorizer,
} from "./project-call-authorizer.js";
import { captureSecurityHttpRequestContent } from "./security-http-request-content.js";
import { parseProjectProxyAuthority } from "./project-proxy-request-target.js";

export interface ProjectProxyConnectTarget {
  hostname: string;
  port: number;
  authority: string;
  authorizationUrl: string;
}

export function parseProjectProxyConnectTarget(target: string): ProjectProxyConnectTarget {
  // CONNECT 隧道内协议对代理不可见，按端口做启发式推断：80 是明文 HTTP 默认端口，
  // 其余（含 443、8443 等 TLS 常见端口）按 HTTPS 授权。Node/undici 对 http:// 请求
  // 走代理时同样发 CONNECT，若一律按 https 会把 http 规则（protocols:["http"]）误判失效。
  const protocol = /:0*80$/u.test(target) ? "http:" : "https:";
  const { url, hostname, port, authority } = parseProjectProxyAuthority(target, protocol, true);
  return {
    hostname,
    port,
    authority,
    authorizationUrl: url.toString(),
  };
}

export async function authorizeProjectProxyTarget(input: {
  workspaceId?: string;
  projectId?: string;
  source: string;
  method: string;
  target: string;
  httpsTunnelSetup?: true;
  httpsDomainOnly?: true;
  authorize: Pick<ProjectCallAuthorizer, "authorize">["authorize"];
}): Promise<void> {
  const method = input.method.trim().toUpperCase();
  const url =
    method === "CONNECT"
      ? parseProjectProxyConnectTarget(input.target).authorizationUrl
      : new URL(input.target).toString();
  const authorizationInput: AuthorizeProjectCallInput = {
    ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
    ...(input.projectId ? { projectId: input.projectId } : {}),
    source: input.source,
    request: { kind: "http", url, method },
    ...(input.httpsTunnelSetup ? { httpsTunnelSetup: true } : {}),
    ...(input.httpsDomainOnly ? { httpsDomainOnly: true } : {}),
    ...(method === "CONNECT"
      ? {
          httpRequestContent: await captureSecurityHttpRequestContent({ url, encrypted: true }),
        }
      : {}),
  };
  await input.authorize(authorizationInput);
}

const RESTRICTED_IPV4_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x00000000, 0x00ffffff],
  [0x0a000000, 0x0affffff],
  [0x64400000, 0x647fffff],
  [0x7f000000, 0x7fffffff],
  [0xa9fe0000, 0xa9feffff],
  [0xac100000, 0xac1fffff],
  [0xc0000000, 0xc00000ff],
  [0xc0000200, 0xc00002ff],
  [0xc0a80000, 0xc0a8ffff],
  [0xc6120000, 0xc613ffff],
  [0xc6336400, 0xc63364ff],
  [0xcb007100, 0xcb0071ff],
  [0xe0000000, 0xffffffff],
];

function isRestrictedIpv4(address: string): boolean {
  const octets = address.split(".").map(Number);
  if (
    octets.length !== 4 ||
    octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return true;
  }
  const [a, b, c, d] = octets as [number, number, number, number];
  const numeric = (a * 0x1000000 + b * 0x10000 + c * 0x100 + d) >>> 0;
  return RESTRICTED_IPV4_RANGES.some(([start, end]) => numeric >= start && numeric <= end);
}

export function isRestrictedProjectProxyAddress(address: string): boolean {
  let normalized = address.trim().toLowerCase();
  const family = isIP(normalized);
  if (family === 4) return isRestrictedIpv4(normalized);
  if (family !== 6) return true;
  try {
    normalized = parseProjectProxyAuthority(`[${normalized}]`, "https:").hostname;
  } catch {
    return true;
  }
  const mappedIpv4 = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u.exec(normalized);
  if (mappedIpv4) {
    const high = Number.parseInt(mappedIpv4[1]!, 16);
    const low = Number.parseInt(mappedIpv4[2]!, 16);
    return isRestrictedIpv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  if (normalized === "::" || normalized === "::1") return true;
  if (normalized.startsWith("2001:db8:")) return true;
  const firstGroup = Number.parseInt(normalized.split(":")[0] || "0", 16);
  return (
    (firstGroup & 0xfe00) === 0xfc00 ||
    (firstGroup & 0xffc0) === 0xfe80 ||
    (firstGroup & 0xff00) === 0xff00
  );
}
