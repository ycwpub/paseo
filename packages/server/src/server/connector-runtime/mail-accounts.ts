import { z } from "zod";
import type { ImapFlowOptions } from "imapflow";
import type SMTPTransport from "nodemailer/lib/smtp-transport/index.js";
import type { ConfiguredSource } from "@getpaseo/protocol/connector-runtime";
import type { MailArtifacts } from "./mail-artifacts.js";
import type { ConnectorFactoryPorts } from "./factories.js";
import type { MailSendConnection } from "./mail-send.js";

export interface MailAccountBinding {
  account: string;
  imap: ImapFlowOptions;
  smtp?: SMTPTransport.Options;
  sentMailbox: string | null;
}

/** Typed connector-runtime failure so the Persona gate maps permission/config errors consistently. */
export class ConnectorRuntimeError extends Error {
  constructor(
    readonly code: "FORBIDDEN" | "INVALID_INPUT" | "UNAVAILABLE",
    message: string,
  ) {
    super(message);
    this.name = "ConnectorRuntimeError";
  }
}

const secureConnectionSchema = z
  .object({
    host: z.string().min(1),
    port: z.number().int().min(1).max(65535),
    secure: z.literal(true),
    auth: z.object({ user: z.email(), pass: z.string().min(1) }).strict(),
  })
  .strict();

// Legacy shape: a single daemon mail credential, account derived from auth.user.
const legacySchema = z
  .object({
    host: z.string().min(1),
    port: z.number().int().min(1).max(65535),
    secure: z.literal(true),
    auth: z.object({ user: z.string().min(1), pass: z.string().min(1) }).strict(),
  })
  .strict();

// Multi-account shape: explicit account plus optional SMTP/sent overrides.
const entrySchema = z
  .object({
    account: z.email().optional(),
    imap: secureConnectionSchema,
    smtp: secureConnectionSchema.optional(),
    sentMailbox: z.string().min(1).max(128).optional(),
  })
  .strict();

function requireAuthUser(
  transport: ImapFlowOptions | SMTPTransport.Options,
  label: "IMAP" | "SMTP",
): string {
  const user = transport.auth?.user;
  if (!user) throw new ConnectorRuntimeError("INVALID_INPUT", `${label} auth user is required`);
  return user;
}

function toBinding(
  account: string,
  imap: ImapFlowOptions,
  smtp: SMTPTransport.Options | undefined,
  sentMailbox: string | null,
): MailAccountBinding {
  const imapUser = requireAuthUser(imap, "IMAP");
  if (smtp && requireAuthUser(smtp, "SMTP") !== imapUser)
    throw new ConnectorRuntimeError("INVALID_INPUT", "SMTP and IMAP accounts must match");
  return { account, imap, smtp, sentMailbox };
}

/** Parses either the legacy single-account daemon config or an array of explicit accounts. */
export function parseMailAccountBindings(raw: unknown): Map<string, MailAccountBinding> {
  const bindings = new Map<string, MailAccountBinding>();
  const entries: MailAccountBinding[] = [];
  if (Array.isArray(raw)) {
    if (!raw.length || raw.length > 8)
      throw new ConnectorRuntimeError("INVALID_INPUT", "Mail account list must be 1-8 entries");
    for (const value of raw) {
      const entry = entrySchema.parse(value);
      const account = entry.account ?? entry.imap.auth.user;
      entries.push(toBinding(account, entry.imap, entry.smtp, entry.sentMailbox?.trim() || null));
    }
  } else {
    const legacy = legacySchema.parse(raw);
    entries.push(toBinding(legacy.auth.user, legacy, undefined, null));
  }
  for (const binding of entries) {
    if (bindings.has(binding.account))
      throw new ConnectorRuntimeError("INVALID_INPUT", "Duplicate mail account binding");
    bindings.set(binding.account, binding);
  }
  return bindings;
}

function bindingFor(
  bindings: Map<string, MailAccountBinding>,
  source: ConfiguredSource,
): MailAccountBinding {
  const binding = bindings.get(source.account);
  if (!binding || binding.account !== source.account)
    throw new ConnectorRuntimeError(
      "FORBIDDEN",
      "Mail account binding unavailable or identity denied",
    );
  return binding;
}

/** Resolvers for `createConnectorFactories`; credential ownership remains the parent's check. */
export function mailConnectorPorts(
  bindings: Map<string, MailAccountBinding>,
  options: {
    authorize: (source: ConfiguredSource) => boolean;
    artifacts?: (source: ConfiguredSource) => MailArtifacts;
  },
): Pick<ConnectorFactoryPorts, "resolveMail" | "resolveMailArtifacts"> {
  return {
    resolveMail: async (source) => {
      if (!options.authorize(source))
        throw new ConnectorRuntimeError("FORBIDDEN", "Mail source access revoked");
      return bindingFor(bindings, source).imap;
    },
    resolveMailArtifacts: options.artifacts,
  };
}

/** Send-side resolver for the same account bindings, mirroring the connector-side identity check. */
export function resolveMailSendConnection(
  bindings: Map<string, MailAccountBinding>,
  account: string,
): MailSendConnection | undefined {
  const binding = bindings.get(account);
  if (!binding || !binding.smtp) return undefined;
  return { smtp: binding.smtp, imap: binding.imap, sentMailbox: binding.sentMailbox };
}
