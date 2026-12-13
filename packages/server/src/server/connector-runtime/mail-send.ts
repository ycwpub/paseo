import { createHash } from "node:crypto";
import { ImapFlow, type ImapFlowOptions } from "imapflow";
import nodemailer from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport/index.js";
import {
  MailSendRequestSchema,
  type MailSendRequest,
  type MailSendReceipt,
} from "@getpaseo/protocol/connector-runtime";
import type { DaemonDatabase } from "../database/index.js";
import type { ConnectorIdentity } from "./connector-service.js";

export type { MailSendRequest, MailSendReceipt };
export interface MailSendConnection {
  smtp: SMTPTransport.Options;
  imap: ImapFlowOptions;
  sentMailbox: string | null;
}
interface Stored {
  receipt: MailSendReceipt;
  mime: string;
}
/** Unknown SMTP outcomes are never retried automatically. Accepted mail retries only Sent append. */
export class MailSendService {
  private readonly pending = new Map<string, Promise<MailSendReceipt>>();
  constructor(
    private readonly options: {
      db: DaemonDatabase;
      authorize: (identity: ConnectorIdentity) => boolean;
      resolve: (identity: ConnectorIdentity) => Promise<MailSendConnection>;
      /** Per-message owner/model decision; absent keeps the existing direct-send behavior. */
      approve?: (input: MailSendRequest) => boolean | Promise<boolean>;
    },
  ) {}
  send(value: MailSendRequest): Promise<MailSendReceipt> {
    const input = MailSendRequestSchema.parse(value),
      key = JSON.stringify([input.ownerId, input.scopeId, input.connectorId, input.operationId]);
    const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const previous = this.pending.get(key);
    const task = (previous ? previous.catch(() => {}) : Promise.resolve()).then(() =>
      this.deliver(input, fingerprint),
    );
    this.pending.set(key, task);
    void task
      .finally(() => {
        if (this.pending.get(key) === task) this.pending.delete(key);
      })
      .catch(() => {});
    return task;
  }
  private assertAuthorized(identity: ConnectorIdentity) {
    if (!this.options.authorize(identity)) throw new Error("Source access was revoked");
  }
  private save(input: MailSendRequest, fingerprint: string, stored: Stored) {
    this.options.db.write((sql) =>
      sql.run(
        "INSERT INTO connector_runtime_mail_sends VALUES (?,?,?,?,?,?) ON CONFLICT(owner,scope,connector,id) DO UPDATE SET data=excluded.data",
        input.ownerId,
        input.scopeId,
        input.connectorId,
        input.operationId,
        fingerprint,
        JSON.stringify(stored),
      ),
    );
  }
  private async deliver(input: MailSendRequest, fingerprint: string): Promise<MailSendReceipt> {
    this.assertAuthorized(input);
    if (this.options.approve && !(await this.options.approve(input)))
      throw new Error("Mail send approval declined");
    const row = this.options.db.read((sql) =>
      sql.get<{ fingerprint: string; data: string }>(
        "SELECT fingerprint,data FROM connector_runtime_mail_sends WHERE owner=? AND scope=? AND connector=? AND id=?",
        input.ownerId,
        input.scopeId,
        input.connectorId,
        input.operationId,
      ),
    );
    if (row && row.fingerprint !== fingerprint)
      throw new Error("Mail operation identifier collision");
    let stored: Stored | undefined = row ? (JSON.parse(row.data) as Stored) : undefined;
    if (
      stored &&
      (stored.receipt.status !== "accepted" ||
        ["claimed", "unknown"].includes(stored.receipt.sentCopy))
    )
      return {
        ...stored.receipt,
        status: stored.receipt.status === "claimed" ? "unknown" : stored.receipt.status,
        sentCopy: stored.receipt.sentCopy === "claimed" ? "unknown" : stored.receipt.sentCopy,
      };
    const connections = await this.options.resolve(input);
    this.assertAuthorized(input);
    if (!stored) {
      const messageId = `<${createHash("sha256")
        .update(
          JSON.stringify([input.ownerId, input.scopeId, input.connectorId, input.operationId]),
        )
        .digest("hex")}@paseo.local>`;
      const composer = nodemailer.createTransport({ streamTransport: true, buffer: true });
      const composed = await composer.sendMail({
        from: input.from,
        to: input.to,
        subject: input.subject,
        text: input.text,
        html: input.html,
        inReplyTo: input.inReplyTo,
        messageId,
        disableFileAccess: true,
        disableUrlAccess: true,
        attachments: input.attachments?.map((attachment) => ({
          filename: attachment.filename,
          contentType: attachment.contentType,
          content: Buffer.from(attachment.contentBase64, "base64"),
        })),
      });
      if (!Buffer.isBuffer(composed.message))
        throw new Error("MIME composer did not produce bytes");
      const mime = composed.message;
      if (mime.length > 6_000_000) throw new Error("Mail send exceeds MIME budget");
      stored = {
        mime: mime.toString("base64"),
        receipt: {
          operationId: input.operationId,
          messageId,
          status: "claimed",
          sentCopy: "pending",
        },
      };
      this.assertAuthorized(input);
      // INSERT, not UPSERT, prevents a second process from sending a claimed operation.
      this.options.db.write((sql) =>
        sql.run(
          "INSERT INTO connector_runtime_mail_sends VALUES (?,?,?,?,?,?)",
          input.ownerId,
          input.scopeId,
          input.connectorId,
          input.operationId,
          fingerprint,
          JSON.stringify(stored),
        ),
      );
      const smtp = nodemailer.createTransport({
        connectionTimeout: 15000,
        greetingTimeout: 15000,
        socketTimeout: 30000,
        ...connections.smtp,
        disableFileAccess: true,
        disableUrlAccess: true,
      });
      try {
        this.assertAuthorized(input);
        const response = await smtp.sendMail({
          envelope: { from: input.from, to: input.to },
          raw: mime,
        });
        stored.receipt = {
          ...stored.receipt,
          status: "accepted",
          accepted: response.accepted.map(String),
          rejected: response.rejected.map(String),
        };
        this.save(input, fingerprint, stored);
      } catch (error) {
        const failure = error as Error & { command?: string; responseCode?: number };
        stored.receipt = {
          ...stored.receipt,
          status:
            failure.responseCode && failure.responseCode >= 400 && failure.responseCode < 600
              ? "rejected"
              : "unknown",
          error: failure.message,
        };
        this.save(input, fingerprint, stored);
        return stored.receipt;
      } finally {
        smtp.close();
      }
    }
    return this.writeSentCopy(input, fingerprint, stored, connections);
  }
  private async writeSentCopy(
    input: MailSendRequest,
    fingerprint: string,
    stored: Stored,
    connections: MailSendConnection,
  ): Promise<MailSendReceipt> {
    let appendIssued = false;
    // Claim Sent separately so another process cannot append the same accepted MIME.
    const claimed = this.options.db.write((sql) => {
      this.assertAuthorized(input);
      const current = JSON.parse(
        sql.get<{ data: string }>(
          "SELECT data FROM connector_runtime_mail_sends WHERE owner=? AND scope=? AND connector=? AND id=?",
          input.ownerId,
          input.scopeId,
          input.connectorId,
          input.operationId,
        )!.data,
      ) as Stored;
      if (
        current.receipt.status !== "accepted" ||
        !["pending", "failed"].includes(current.receipt.sentCopy)
      )
        return current;
      current.receipt.sentCopy = "claimed";
      this.save(input, fingerprint, current);
      return null;
    });
    if (claimed)
      return {
        ...claimed.receipt,
        sentCopy: claimed.receipt.sentCopy === "claimed" ? "unknown" : claimed.receipt.sentCopy,
      };
    try {
      this.assertAuthorized(input);
      if (connections.sentMailbox === null) stored.receipt.sentCopy = "provider_managed";
      else {
        const imap = new ImapFlow({
          connectionTimeout: 15000,
          greetingTimeout: 15000,
          socketTimeout: 30000,
          ...connections.imap,
          disableAutoIdle: true,
        });
        imap.on("error", () => {});
        try {
          await imap.connect();
          this.assertAuthorized(input);
          appendIssued = true;
          if (
            !(await imap.append(connections.sentMailbox, Buffer.from(stored.mime, "base64"), [
              "\\Seen",
            ]))
          )
            throw new Error("Sent append was not acknowledged");
          stored.receipt.sentCopy = "appended";
        } finally {
          imap.close();
        }
      }
      stored.receipt.status = "sent";
      delete stored.receipt.error;
    } catch (error) {
      stored.receipt.sentCopy = appendIssued ? "unknown" : "failed";
      stored.receipt.error = (error as Error).message;
    }
    this.save(input, fingerprint, stored);
    return stored.receipt;
  }
}
