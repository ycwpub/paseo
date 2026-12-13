import { z } from "zod";
import { PersonalTaskReviewSchema, PersonalTaskRunSchema } from "@getpaseo/protocol/personal-tasks";
import type { DaemonDatabase } from "../database/index.js";
import type { LearningEvidenceAdapter } from "../knowledge-archive/index.js";
import type { ConnectorFactories } from "../connector-runtime/configured-sources.js";
import { GitHubSourceSettingsSchema } from "@getpaseo/protocol/connector-runtime";
import {
  parseMailAccountBindings,
  mailConnectorPorts,
  resolveMailSendConnection,
  type MailAccountBinding,
} from "../connector-runtime/mail-accounts.js";
import { createConnectorFactories } from "../connector-runtime/factories.js";
import { PersonaRpcError } from "./runtime.js";
import type { MailSendConnection } from "../connector-runtime/mail-send.js";
import { createPublicKey } from "node:crypto";
import path from "node:path";
import { ExtensionManifestSchema } from "@getpaseo/protocol/extension-compatibility";
import type { TrustedExtensionPorts } from "./extension-effects.js";

export function daemonExtensionPorts(env: NodeJS.ProcessEnv): TrustedExtensionPorts | undefined {
  if (!env.PASEO_PERSONA_EXTENSION_TRUST_JSON) return undefined;
  const config = z
    .object({
      keys: z.record(z.string(), z.string()),
      packages: z
        .record(
          z.string(),
          z
            .object({
              runtime: z.string().refine(path.isAbsolute),
              files: z
                .array(
                  z
                    .object({
                      root: z.string().refine(path.isAbsolute),
                      path: z.string(),
                      contribution: z.string(),
                      write: z.boolean(),
                    })
                    .strict(),
                )
                .max(64)
                .default([]),
              network: z
                .array(
                  z
                    .object({
                      contribution: z.string(),
                      origin: z.url(),
                      methods: z.array(z.enum(["GET", "POST"])),
                    })
                    .strict(),
                )
                .max(64)
                .default([]),
            })
            .strict(),
        )
        .default({}),
    })
    .strict()
    .parse(JSON.parse(env.PASEO_PERSONA_EXTENSION_TRUST_JSON));
  const keys = Object.fromEntries(
    Object.entries(config.keys).map(([id, pem]) => [id, createPublicKey(pem)]),
  );
  if (
    Object.keys(keys).length > 32 ||
    Object.values(keys).some((key) => key.asymmetricKeyType !== "ed25519")
  )
    throw new Error("Extension trust requires bounded Ed25519 keys");
  return {
    keys,
    async resolve(authority, installed) {
      if (authority.principalId !== "owner" || !authority.allows("workspace.write")) return null;
      const granted = config.packages[installed.id];
      if (!granted) return null;
      const manifest = ExtensionManifestSchema.parse(JSON.parse(installed.manifest));
      const entry = manifest.command[1];
      if (
        !entry ||
        path.isAbsolute(entry) ||
        entry.split(/[\\/]/).some((part) => part === "..") ||
        entry.startsWith("-")
      )
        throw new Error("Signed extension entry is not a retained relative file");
      return {
        executable: granted.runtime,
        args: [path.join(installed.path, entry), ...manifest.command.slice(2)],
        files: granted.files,
        network: granted.network,
      };
    },
  };
}

export function daemonMailSendConnection(env: NodeJS.ProcessEnv): MailSendConnection | undefined {
  if (!env.PASEO_PERSONA_SMTP_CONFIG_JSON || !env.PASEO_PERSONA_MAIL_CONFIG_JSON) return undefined;
  const secureConnection = z
    .object({
      host: z.string().min(1),
      port: z.number().int().min(1).max(65535),
      secure: z.literal(true),
      auth: z.object({ user: z.email(), pass: z.string().min(1) }).strict(),
    })
    .strict();
  const smtp = secureConnection.parse(JSON.parse(env.PASEO_PERSONA_SMTP_CONFIG_JSON));
  const imap = secureConnection.parse(JSON.parse(env.PASEO_PERSONA_MAIL_CONFIG_JSON));
  if (smtp.auth.user !== imap.auth.user)
    throw new PersonaRpcError("FORBIDDEN", "SMTP and IMAP accounts must match");
  return {
    smtp,
    imap,
    sentMailbox: env.PASEO_PERSONA_SENT_MAILBOX?.trim() || "Sent",
  };
}

/** Parses the multi-account array or the legacy single daemon mail credential into bindings. */
export function daemonMailBindings(
  env: NodeJS.ProcessEnv,
): Map<string, MailAccountBinding> | undefined {
  const rawAccounts = env.PASEO_PERSONA_MAIL_ACCOUNTS_JSON?.trim();
  if (rawAccounts) return parseMailAccountBindings(JSON.parse(rawAccounts));
  const rawMail = env.PASEO_PERSONA_MAIL_CONFIG_JSON?.trim();
  if (!rawMail) return undefined;
  return parseMailAccountBindings(JSON.parse(rawMail));
}

/** Multi-account send resolver; legacy single-account send stays in `daemonMailSendConnection`. */
export function daemonMailSendResolver(
  env: NodeJS.ProcessEnv,
): ((account: string) => MailSendConnection | undefined) | undefined {
  const bindings = daemonMailBindings(env);
  if (!bindings) return undefined;
  return (account) => resolveMailSendConnection(bindings, account);
}

export function taskLearningEvidence(database: DaemonDatabase): LearningEvidenceAdapter {
  return {
    async getReview(access, reviewId) {
      const row = database.read((sql) =>
        sql.get<{ payload: string }>(
          "SELECT payload FROM personal_tasks_reviews WHERE id=? AND owner_id=?",
          reviewId,
          access.ownerId,
        ),
      );
      if (!row) return null;
      const review = PersonalTaskReviewSchema.parse(JSON.parse(row.payload));
      if (review.decision !== "accept") return null;
      const record = database.read((sql) =>
        sql.get<{ payload: string }>(
          "SELECT payload FROM personal_tasks_runs WHERE id=? AND owner_id=?",
          review.runId,
          access.ownerId,
        ),
      );
      if (!record) return null;
      const run = PersonalTaskRunSchema.parse(JSON.parse(record.payload));
      const accepted = new Set(review.acceptance?.flatMap((a) => a.evidenceIds));
      for (const evidence of run.evidence) {
        if (!accepted.has(evidence.id) || !evidence.uri?.startsWith("paseo-archive://record?"))
          continue;
        const url = new URL(evidence.uri);
        const sourceId = url.searchParams.get("sourceId"),
          entryId = url.searchParams.get("entryId"),
          revision = Number(url.searchParams.get("revision"));
        if (!sourceId || !entryId || !Number.isSafeInteger(revision) || revision < 1) continue;
        const source = database.read((sql) =>
          sql.get(
            "SELECT id FROM knowledge_archive_sources WHERE id=? AND owner_id=?",
            sourceId,
            access.ownerId,
          ),
        );
        if (source)
          return {
            reviewId: review.id,
            taskId: review.todoId,
            verdict: "accepted",
            sourceId,
            entryId,
            entryRevision: revision,
          };
      }
      return null;
    },
  };
}

// Daemon-admin opt-in credentials are resolved here, never from RPC source settings.
export function daemonConnectorFactories(env: NodeJS.ProcessEnv): ConnectorFactories {
  const factories: ConnectorFactories = {};
  const githubToken = env.PASEO_PERSONA_GITHUB_TOKEN?.trim();
  if (githubToken) {
    const built = createConnectorFactories({
      resolveGitHubToken: async (source) => {
        if (
          source.ownerId !== "owner" ||
          source.scopeId !== "personal:owner" ||
          source.credentialRef !== "daemon:persona-github"
        )
          throw new PersonaRpcError("FORBIDDEN", "GitHub credential reference is not authorized");
        const settings = GitHubSourceSettingsSchema.parse(source.settings);
        if (settings.baseUrl && settings.baseUrl !== "https://api.github.com")
          throw new PersonaRpcError("FORBIDDEN", "GitHub credential is bound to api.github.com");
        return githubToken;
      },
    });
    factories.github = built.github;
  }
  const mailBindings = daemonMailBindings(env);
  if (mailBindings) {
    const mailPorts = mailConnectorPorts(mailBindings, {
      authorize: (source) =>
        source.ownerId === "owner" &&
        source.scopeId === "personal:owner" &&
        source.credentialRef === "daemon:persona-mail",
    });
    const built = createConnectorFactories({ resolveMail: mailPorts.resolveMail });
    factories.mail = built.mail;
  }
  return factories;
}
