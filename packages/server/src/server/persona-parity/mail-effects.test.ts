import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type TLSSocket } from "node:tls";
import pino from "pino";
import { expect, test } from "vitest";
import { openDaemonDatabase } from "../database/index.js";
import { daemonMailSendConnection } from "./daemon-ports.js";
import { PersonaParityRuntime, personaParitySchemas } from "./runtime.js";

test("secure owner mail RPC sends actual MIME over TLS, rejects spoofed From and persists replay across restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "persona-smtp-effects-"));
  const key = join(root, "key.pem"),
    cert = join(root, "cert.pem");
  execFileSync(
    "/usr/bin/openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
    ],
    { stdio: "ignore" },
  );
  const sockets = new Set<TLSSocket>(),
    received: string[] = [];
  const smtp = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.write("220 local TLS fixture\r\n");
    let buffer = "",
      body: string[] | undefined;
    socket.on("data", (chunk) => {
      buffer += chunk.toString();
      while (buffer.includes("\r\n")) {
        const end = buffer.indexOf("\r\n"),
          line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (body) {
          if (line === ".") {
            received.push(body.join("\r\n"));
            body = undefined;
            socket.write("250 accepted\r\n");
          } else body.push(line);
        } else if (line.startsWith("EHLO")) socket.write("250-local\r\n250 AUTH PLAIN\r\n");
        else if (line.startsWith("AUTH")) socket.write("235 authenticated\r\n");
        else if (line === "DATA") {
          body = [];
          socket.write("354 body\r\n");
        } else if (line === "QUIT") socket.end("221 bye\r\n");
        else socket.write("250 OK\r\n");
      }
    });
  });
  await new Promise<void>((resolve) => smtp.listen(0, "127.0.0.1", resolve));
  const port = (smtp.address() as { port: number }).port;
  const config = {
    host: "127.0.0.1",
    port,
    secure: true as const,
    auth: { user: "owner@example.com", pass: "fixture" },
  };
  expect(() =>
    daemonMailSendConnection({
      PASEO_PERSONA_SMTP_CONFIG_JSON: JSON.stringify({
        ...config,
        secure: false,
      }),
      PASEO_PERSONA_MAIL_CONFIG_JSON: JSON.stringify(config),
    }),
  ).toThrow();
  expect(() =>
    daemonMailSendConnection({
      PASEO_PERSONA_SMTP_CONFIG_JSON: JSON.stringify(config),
      PASEO_PERSONA_MAIL_CONFIG_JSON: JSON.stringify({
        ...config,
        auth: { user: "other@example.com", pass: "fixture" },
      }),
    }),
  ).toThrow(/match/);
  const connection = daemonMailSendConnection({
    PASEO_PERSONA_SMTP_CONFIG_JSON: JSON.stringify(config),
    PASEO_PERSONA_MAIL_CONFIG_JSON: JSON.stringify(config),
  })!;
  const logger = pino({ level: "silent" });
  const open = () =>
    openDaemonDatabase({
      path: join(root, "daemon.db"),
      modules: personaParitySchemas,
      logger,
    });
  let database = open();
  // The self-signed fixture CA exception is injected only in tests, not accepted by daemon config.
  const options = () => ({
    database,
    root,
    mailSend: {
      ...connection,
      smtp: { ...connection.smtp, tls: { rejectUnauthorized: false } },
      sentMailbox: null,
    },
    connectorFactories: {
      mail: async (source: { connectorId: string; account: string }) => ({
        id: source.connectorId,
        account: source.account,
        kind: "mail" as const,
        readPage: async () => ({ events: [], cursor: null, hasMore: false }),
      }),
    },
  });
  let runtime = new PersonaParityRuntime(options());
  const call = (operation: string, input: Record<string, unknown>, principalId = "owner") =>
    runtime.dispatch(
      {
        type: "persona.mutate.request",
        payload: {
          requestId: "mail-effects",
          module: "connector-runtime",
          operation,
          input,
        },
      },
      { principalId, allows: () => true },
    );
  try {
    expect(
      (
        await call("configure", {
          connectorId: "mail-1",
          kind: "mail",
          account: config.auth.user,
          credentialRef: "daemon:persona-mail",
          enabled: true,
          settings: { mailboxes: ["INBOX"] },
        })
      ).payload.error,
    ).toBeUndefined();
    const message = {
      connectorId: "mail-1",
      operationId: "send-1",
      from: config.auth.user,
      to: ["recipient@example.com"],
      subject: "Original TLS MIME",
      text: "Actual original body",
    };
    expect(
      (await call("sendMail", { ...message, from: "spoofed@example.com" })).payload.error?.code,
    ).toBe("FORBIDDEN");
    expect((await call("sendMail", message, "other")).payload.error).toBeDefined();
    expect(received).toHaveLength(0);
    const sent = await call("sendMail", message);
    expect(sent.payload.error).toBeUndefined();
    expect(sent.payload.result).toMatchObject({
      status: "sent",
      sentCopy: "provider_managed",
    });
    expect(received[0]).toContain("Actual original body");
    expect(received[0]).toContain("From: owner@example.com");
    expect((await call("sendMail", message)).payload.result).toEqual(sent.payload.result);
    await runtime.close();
    database.close();
    database = open();
    runtime = new PersonaParityRuntime(options());
    await runtime.start();
    expect((await call("sendMail", message)).payload.result).toEqual(sent.payload.result);
    expect(received).toHaveLength(1);
    expect((await call("sendMail", { ...message, text: "changed" })).payload.error).toBeDefined();
    expect((await call("revoke", { connectorId: "mail-1" })).payload.error).toBeUndefined();
    expect(
      (await call("sendMail", { ...message, operationId: "revoked" })).payload.error,
    ).toBeDefined();
    expect(received).toHaveLength(1);
  } finally {
    await runtime.close();
    database.close();
    sockets.forEach((socket) => socket.destroy());
    await new Promise<void>((resolve) => smtp.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});
