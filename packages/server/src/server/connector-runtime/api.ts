import {
  ConfiguredSourceSchema,
  ConnectorIdentitySchema,
  ConnectorSyncSchema,
  ConnectorCallSchema,
  MailSendRequestSchema,
} from "@getpaseo/protocol/connector-runtime";
import { InboxContextSchema, type InboxContext } from "@getpaseo/protocol/personal-inbox";
import type { ConfiguredConnectorRegistry } from "./configured-sources.js";
import type { BrowserCaptureService } from "./browser-http.js";
import type { MailSendService } from "./mail-send.js";

/** Parent RPC handlers pass authenticated context, never payload-supplied identity. */
export function createConnectorApi(options: {
  sources: ConfiguredConnectorRegistry;
  captures: BrowserCaptureService;
  mail?: MailSendService;
}) {
  const authenticated = (value: unknown, context: InboxContext) => ({
    ...(typeof value === "object" && value !== null ? value : {}),
    ...InboxContextSchema.parse(context),
  });
  return {
    capabilities: (value: unknown, context: InboxContext) =>
      options.sources.capabilities(ConnectorIdentitySchema.parse(authenticated(value, context))),
    call: (value: unknown, context: InboxContext) =>
      options.sources.call(ConnectorCallSchema.parse(authenticated(value, context))),
    configure: (value: unknown, context: InboxContext) =>
      options.sources.configure(ConfiguredSourceSchema.parse(authenticated(value, context))),
    list: (context: InboxContext) => options.sources.list(InboxContextSchema.parse(context)),
    revoke: (value: unknown, context: InboxContext) =>
      options.sources.revoke(ConnectorIdentitySchema.parse(authenticated(value, context))),
    sync: (value: unknown, context: InboxContext) =>
      options.sources.sync(ConnectorSyncSchema.parse(authenticated(value, context))),
    submit: (value: unknown, context: InboxContext) =>
      options.captures.submit(InboxContextSchema.parse(context), value),
    sendMail: (value: unknown, context: InboxContext) => {
      if (!options.mail) throw new Error("Mail sending is not installed");
      const input = MailSendRequestSchema.parse(authenticated(value, context));
      if (
        !options.sources
          .list(context)
          .some(
            (source) =>
              source.connectorId === input.connectorId && source.kind === "mail" && source.enabled,
          )
      )
        throw new Error("Mail source disabled or revoked");
      return options.mail.send(input);
    },
  };
}
