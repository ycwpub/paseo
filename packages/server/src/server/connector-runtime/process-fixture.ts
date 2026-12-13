import pino from "pino";
import { openDaemonDatabase } from "../database/index.js";
import { personalInboxSchema } from "../personal-inbox/schema.js";
import { connectorRuntimeSchema } from "./schema.js";
import { ConfiguredConnectorRegistry } from "./configured-sources.js";
import { createConnectorInbox } from "./guarded-inbox.js";
import { createGitHubConnector } from "./github-connector.js";
import { BrowserCaptureService } from "./browser-http.js";

async function main() {
  const [file, mode, baseUrl] = process.argv.slice(2);
  const db = openDaemonDatabase({
    path: file!,
    modules: [personalInboxSchema, connectorRuntimeSchema],
    logger: pino({ level: "silent" }),
  });
  const inbox = createConnectorInbox({ database: db, now: () => 100 });
  const context = { ownerId: "owner", scopeId: "personal" },
    identity = { ...context, connectorId: "github" };
  const registry = new ConfiguredConnectorRegistry({
    db,
    inbox,
    authorize: () => true,
    factories: {
      github: async (source) =>
        createGitHubConnector({
          id: source.connectorId,
          account: source.account,
          token: "fixture-token",
          baseUrl,
        }),
    },
  });
  try {
    if (mode === "init")
      await registry.configure({
        ...identity,
        kind: "github",
        account: "octocat",
        enabled: true,
        settings: {},
        credentialRef: "fixture",
      });
    else await registry.restore();
    if (mode === "revoke") registry.revoke(identity);
    let sync, error;
    try {
      sync = await registry.sync(identity);
    } catch (failure) {
      error = (failure as Error).message;
    }
    const captures = new BrowserCaptureService({
      db,
      inbox,
      authorize: () => true,
      now: () => (mode === "init" ? 100 : 200),
    });
    const receipt = await captures.submit(context, {
      batchId: "process-batch",
      drafts: [
        {
          id: "process-draft",
          title: "Process",
          url: "https://example.com/page",
          quote: "Durable",
          note: "",
          createdAt: 1,
        },
      ],
    });
    process.stdout.write(
      JSON.stringify({
        sync,
        error,
        receipt,
        sources: registry.list(context),
        items: inbox.list(context),
      }),
    );
  } finally {
    registry.stop();
    db.close();
  }
}
void main().catch((error) => {
  process.stderr.write(String(error));
  process.exitCode = 1;
});
