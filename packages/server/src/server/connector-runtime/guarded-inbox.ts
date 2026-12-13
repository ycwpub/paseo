import type { InboxBatch } from "@getpaseo/protocol/personal-inbox";
import { PersonalInboxService, type PersonalInboxOptions } from "../personal-inbox/service.js";

/** Keep the parent's classifier/policy, but recheck source permissions inside the write transaction. */
export function createConnectorInbox(options: PersonalInboxOptions) {
  const inbox = new PersonalInboxService(options);
  return Object.assign(inbox, {
    ingestAuthorizedBatch(input: InboxBatch, assertAuthorized: () => void) {
      assertAuthorized();
      const database = {
        read: options.database.read.bind(options.database),
        close() {
          throw new Error("A guarded Inbox cannot close the parent database");
        },
        write: ((callback) =>
          options.database.write((sql) => {
            assertAuthorized();
            return callback(sql);
          })) as PersonalInboxOptions["database"]["write"],
      };
      return new PersonalInboxService({ ...options, database }).ingestBatch(input);
    },
  });
}
export type ConnectorInbox = ReturnType<typeof createConnectorInbox>;
