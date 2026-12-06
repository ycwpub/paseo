import { once } from "node:events";
import net, { type AddressInfo } from "node:net";
import tls from "node:tls";
import { describe, expect, it } from "vitest";
import { generateMitmCertificateAuthority, signMitmLeafCertificate } from "./project-mitm-ca.js";
import {
  createSandboxTlsTunnel,
  readSandboxRequestTarget,
  sandboxHostHeaderValues,
} from "./project-sandbox-runtime-adapter.js";

async function verifyTlsFixture(bufferHead: boolean): Promise<void> {
  const ca = await generateMitmCertificateAuthority();
  const leaf = signMitmLeafCertificate(ca, "example.test", false);
  const failures: Error[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    const start = (head: Buffer) =>
      createSandboxTlsTunnel({
        socket,
        head,
        leaf,
        validateServerName: (name) => {
          if (name !== "example.test") throw new Error("wrong SNI");
        },
        onFailure: (error) => failures.push(error),
        onRequest: (_request, response) => response.end("decrypted"),
      });
    if (bufferHead) {
      socket.once("readable", () => start(socket.read(5) as Buffer));
    } else {
      start(Buffer.alloc(0));
    }
  });
  let client: tls.TLSSocket | undefined;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    client = tls.connect({
      host: "127.0.0.1",
      port: (server.address() as AddressInfo).port,
      ca: ca.certPem,
      servername: "example.test",
    });
    await once(client, "secureConnect");
    client.write("GET / HTTP/1.1\r\nHost: example.test\r\nConnection: close\r\n\r\n");
    const chunks: Buffer[] = [];
    for await (const chunk of client) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks).toString()).toContain("decrypted");
    expect(failures).toEqual([]);
  } finally {
    client?.destroy();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function verifyRejectedCertificate(): Promise<void> {
  const ca = await generateMitmCertificateAuthority();
  const otherCa = await generateMitmCertificateAuthority();
  const leaf = signMitmLeafCertificate(ca, "example.test", false);
  const failures: NodeJS.ErrnoException[] = [];
  let closed!: () => void;
  const peerClosed = new Promise<void>((resolve) => {
    closed = resolve;
  });
  const server = net.createServer((socket) => {
    createSandboxTlsTunnel({
      socket,
      head: Buffer.alloc(0),
      leaf,
      validateServerName: () => {},
      onFailure: (error) => failures.push(error),
      onRequest: () => {
        throw new Error("client rejected certificate but reached HTTP");
      },
    });
    socket.once("close", closed);
  });
  let client: tls.TLSSocket | undefined;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    client = tls.connect({
      host: "127.0.0.1",
      port: (server.address() as AddressInfo).port,
      ca: otherCa.certPem,
      servername: "example.test",
    });
    await expect(once(client, "secureConnect")).rejects.toThrow();
    client.destroy();
    await peerClosed;
    expect(failures).toHaveLength(1);
    expect(failures[0]?.code).toBeTruthy();
  } finally {
    client?.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("sandbox-runtime proxy adapter", () => {
  it("retains signed targets and exposes the runtime's ambiguous-path decision", () => {
    expect(readSandboxRequestTarget("/signed?sig=a%2Fb%252F", true).forwarded).toBe(
      "/signed?sig=a%2Fb%252F",
    );
    expect(readSandboxRequestTarget("/signed?", true).forwarded).toBe("/signed?");
    expect(readSandboxRequestTarget("//admin", true)).toMatchObject({
      ambiguous: true,
      normalized: "/admin",
    });
    expect(readSandboxRequestTarget("//admin", true).forwarded).toBeUndefined();
    expect(readSandboxRequestTarget("//admin", false).forwarded).toBe("//admin");
    expect(sandboxHostHeaderValues(["HOST", "a", "host", "b"])).toEqual(["a", "b"]);
  });

  it.each([false, true])("serves real TLS with buffered ClientHello bytes: %s", verifyTlsFixture);
  it(
    "reports once when a Node client rejects the CA and closes without a TLS alert",
    verifyRejectedCertificate,
  );

  it("reports and closes a client that never finishes its TLS handshake", async () => {
    const ca = await generateMitmCertificateAuthority();
    const leaf = signMitmLeafCertificate(ca, "example.test", false);
    const failures: NodeJS.ErrnoException[] = [];
    const server = net.createServer((socket) =>
      createSandboxTlsTunnel({
        socket,
        head: Buffer.alloc(0),
        leaf,
        handshakeTimeoutMs: 25,
        validateServerName: () => {},
        onFailure: (error) => failures.push(error),
        onRequest: () => {
          throw new Error("unestablished tunnel reached HTTP");
        },
      }),
    );
    let client: net.Socket | undefined;
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      client = net.connect((server.address() as AddressInfo).port, "127.0.0.1");
      await once(client, "close");
      expect(failures).toHaveLength(1);
      expect(failures[0]?.code).toBe("ERR_TLS_HANDSHAKE_TIMEOUT");
    } finally {
      client?.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
