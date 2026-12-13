export { connectorRuntimeSchema } from "./schema.js";
export {
  connectorRuntimeConfigRegistry,
  connectorRuntimeApiRegistry,
} from "@getpaseo/protocol/connector-runtime";
export { createConnectorInbox, type ConnectorInbox } from "./guarded-inbox.js";
export {
  ConnectorService,
  type ConnectorAdapter,
  type ConnectorIdentity,
  type ConnectorServiceOptions,
} from "./connector-service.js";
export {
  ConfiguredConnectorRegistry,
  type ConnectorFactories,
  type ManagedConnector,
} from "./configured-sources.js";
export { createConnectorFactories, type ConnectorFactoryPorts } from "./factories.js";
export { createConnectorApi } from "./api.js";
export {
  createConnectorChannel,
  createConnectorChannelBinding,
  type ChannelTransport,
  type ConnectorChannel,
  type ConnectorChannelTransportFactory,
  type OriginalChannelTransport,
} from "./channel.js";
export {
  connectorSettlement,
  connectorSourceTriage,
  normalizeConnectorDisposition,
} from "./classification.js";
export { createAuthorizedCommandPort, type AuthorizedCommandPort } from "./command-port.js";
export { createRemoteIMessageConnector } from "./remote-imessage.js";
export { MailAttachmentStore, type MailArtifacts } from "./mail-artifacts.js";
export {
  BrowserCaptureService,
  createConnectorHttpRouter,
  validateBrowserBatch,
  type BrowserPairingPort,
} from "./browser-http.js";
export { createMailConnector, type MailConnectorOptions } from "./mail-connector.js";
export {
  MailSendService,
  type MailSendConnection,
  type MailSendRequest,
  type MailSendReceipt,
} from "./mail-send.js";
export {
  parseMailAccountBindings,
  mailConnectorPorts,
  resolveMailSendConnection,
  type MailAccountBinding,
} from "./mail-accounts.js";
export {
  MailWatchLifecycle,
  type MailWatchLifecycleOptions,
  type MailWatchState,
} from "./mail-watch.js";
export {
  summarizeMailSend,
  approveMailSend,
  buildMailReply,
  type MailReplyOriginal,
} from "./mail-compose.js";
export { createGitHubConnector } from "./github-connector.js";
export {
  createOriginalsConnector,
  type OriginalsReadPort,
  type OriginalMessage,
} from "./originals-connector.js";
export { createIMessageConnector } from "./imessage-connector.js";
export { readIMessagePage, decodeIMessageBody } from "./imessage-reader.js";
