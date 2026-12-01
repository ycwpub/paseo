import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import tls from "node:tls";
// All private sandbox-runtime APIs stay here. The exact dependency is intentional:
// upgrades must pass the wire/TLS regressions before these imports may change.
import {
  hostHeaderValues,
  readRequestTarget,
} from "@anthropic-ai/sandbox-runtime/dist/sandbox/request-filter.js";
import {
  boundTunnel,
  serverTlsOn,
  TUNNEL_TIMEOUTS,
} from "@anthropic-ai/sandbox-runtime/dist/sandbox/tls-terminate-proxy.js";

export function readSandboxRequestTarget(rawTarget: string, enforcePath: boolean) {
  return readRequestTarget(rawTarget, undefined, enforcePath ? "refuse" : "asSpelled");
}

export const sandboxHostHeaderValues = hostHeaderValues;

interface SandboxTlsTunnelOptions {
  socket: Duplex;
  head: Buffer;
  leaf: { keyPem: string; certPem: string };
  validateServerName: (name: string) => void;
  onFailure: (error: NodeJS.ErrnoException) => void;
  onRequest: (request: IncomingMessage, response: ServerResponse) => void;
  handshakeTimeoutMs?: number;
}

/** Never listens on a port. The caller's authenticated connection owns its handler. */
export function createSandboxTlsTunnel(options: SandboxTlsTunnelOptions): void {
  const { socket, head, leaf } = options;
  const secureContext = tls.createSecureContext({ key: leaf.keyPem, cert: leaf.certPem });
  const inner = http.createServer(
    { keepAliveTimeout: TUNNEL_TIMEOUTS.keepAliveMs },
    options.onRequest,
  );
  inner.on("request", (request, response) => {
    request.on("error", () => response.destroy());
    response.on("error", () => socket.destroy());
  });
  inner.on("clientError", (_error, client) => client.destroy());
  inner.on("upgrade", (_request, client) => client.destroy());
  let identityFailure: NodeJS.ErrnoException | undefined;
  const { tls: cleartext, outbound } = serverTlsOn(
    socket,
    head,
    {
      secureContext,
      ALPNProtocols: ["http/1.1"],
      SNICallback: (name, callback) => {
        try {
          options.validateServerName(name);
          callback(null, secureContext);
        } catch (error) {
          identityFailure = error instanceof Error ? error : new Error(String(error));
          callback(identityFailure);
        }
      },
    },
    () => {},
  );
  let established = false;
  let failed = false;
  const fail = (error: NodeJS.ErrnoException) => {
    if (!established && !failed) {
      failed = true;
      options.onFailure(identityFailure ?? error);
    }
    socket.destroy();
    cleartext.destroy();
  };
  const deadline = setTimeout(
    () =>
      fail(
        Object.assign(new Error("Project proxy TLS handshake timed out"), {
          code: "ERR_TLS_HANDSHAKE_TIMEOUT",
        }),
      ),
    options.handshakeTimeoutMs ?? 10_000,
  );
  deadline.unref();
  cleartext.once("secure", () => {
    established = true;
    clearTimeout(deadline);
  });
  cleartext.on("error", fail);
  const onClosed = () => {
    clearTimeout(deadline);
    // A Node client may reject the certificate and close without sending a TLS
    // alert. That still failed inspection; preserve identity failures separately.
    fail(
      Object.assign(new Error("Project proxy TLS handshake closed"), {
        code: "TLS_HANDSHAKE_CLOSED",
      }),
    );
  };
  socket.once("close", onClosed);
  cleartext.once("close", onClosed);
  boundTunnel(inner, cleartext, outbound, socket, TUNNEL_TIMEOUTS, () => established);
  inner.emit("connection", cleartext);
}
