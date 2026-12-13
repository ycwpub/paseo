import { z } from "zod";
import {
  MailSourceSettingsSchema,
  GitHubSourceSettingsSchema,
  IMessageSourceSettingsSchema,
  type ConfiguredSource,
} from "@getpaseo/protocol/connector-runtime";
import type { ImapFlowOptions } from "imapflow";
import type { ConnectorFactories } from "./configured-sources.js";
import { createMailConnector } from "./mail-connector.js";
import { createGitHubConnector } from "./github-connector.js";
import { createIMessageConnector } from "./imessage-connector.js";
import { createOriginalsConnector, type OriginalsReadPort } from "./originals-connector.js";
import type { MailArtifacts } from "./mail-artifacts.js";
import type { AuthorizedCommandPort } from "./command-port.js";
import { createRemoteIMessageConnector } from "./remote-imessage.js";

export interface ConnectorFactoryPorts {
  resolveMail?: (source: ConfiguredSource) => Promise<ImapFlowOptions>;
  resolveGitHubToken?: (source: ConfiguredSource) => Promise<string>;
  resolveOriginals?: (source: ConfiguredSource) => Promise<OriginalsReadPort>;
  resolveMailArtifacts?: (source: ConfiguredSource) => MailArtifacts;
  resolveAuthorizedSSH?: (source: ConfiguredSource) => Promise<AuthorizedCommandPort>;
}
/** Resolvers must verify owner/scope and credentialRef using the parent's credential service. */
export function createConnectorFactories(ports: ConnectorFactoryPorts): ConnectorFactories {
  return {
    mail: async (source) => {
      if (!source.credentialRef || !ports.resolveMail)
        throw new Error("No authorized mail credential resolver installed");
      // Authorization and identity binding precede settings validation so credential
      // denials surface as FORBIDDEN instead of a schema INVALID_INPUT.
      const imap = await ports.resolveMail(source);
      const settings = MailSourceSettingsSchema.parse(source.settings);
      return createMailConnector({
        id: source.connectorId,
        account: source.account,
        mailboxes: settings.mailboxes,
        imap,
        artifacts: ports.resolveMailArtifacts?.(source),
      });
    },
    github: async (source) => {
      if (!source.credentialRef || !ports.resolveGitHubToken)
        throw new Error("No authorized GitHub credential resolver installed");
      const settings = GitHubSourceSettingsSchema.parse(source.settings);
      return createGitHubConnector({
        id: source.connectorId,
        account: source.account,
        token: await ports.resolveGitHubToken(source),
        baseUrl: settings.baseUrl,
      });
    },
    imessage: async (source) => {
      const settings = IMessageSourceSettingsSchema.parse(source.settings);
      if (settings.machine) {
        if (!ports.resolveAuthorizedSSH)
          throw new Error("No authorized remote Mac SSH command resolver installed");
        return createRemoteIMessageConnector({
          id: source.connectorId,
          account: source.account,
          port: await ports.resolveAuthorizedSSH(source),
        });
      }
      return createIMessageConnector({
        id: source.connectorId,
        accountId: source.account,
        databasePath: settings.databasePath!,
        sqliteBinary: settings.sqliteBinary,
      });
    },
    ...Object.fromEntries(
      (["lark", "wecom"] as const).map((kind) => [
        kind,
        async (source: ConfiguredSource) => {
          if (!ports.resolveOriginals)
            throw new Error(`No authorized ${kind} originals reader installed`);
          z.object({}).strict().parse(source.settings);
          return createOriginalsConnector({
            id: source.connectorId,
            kind,
            account: source.account,
            port: await ports.resolveOriginals(source),
          });
        },
      ]),
    ),
  };
}
