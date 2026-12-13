import path from "node:path";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createHash } from "node:crypto";
import { z } from "zod";
import { IMessageSourceSettingsSchema } from "@getpaseo/protocol/connector-runtime";
import type { ConnectorFactories } from "../connector-runtime/configured-sources.js";
import { createAuthorizedCommandPort } from "../connector-runtime/command-port.js";
import { createRemoteIMessageConnector } from "../connector-runtime/remote-imessage.js";
import { createIMessageConnector } from "../connector-runtime/imessage-connector.js";

const identifier = z.string().min(1).max(256);
const absolute = z.string().refine(path.isAbsolute);
const base = { connectorId: identifier, account: identifier, credentialRef: identifier };
export const DaemonMachineRoutesSchema = z
  .array(
    z.discriminatedUnion("kind", [
      z.strictObject({
        ...base,
        kind: z.literal("remote"),
        machine: identifier,
        executable: absolute,
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        args: z.array(z.string().max(4000)).max(64),
      }),
      z.strictObject({
        ...base,
        kind: z.literal("local"),
        databasePath: absolute,
        sqliteBinary: absolute,
      }),
    ]),
  )
  .max(32);

/** Trusted wrappers receive one base64 JSON argument; no wire-selected command, host or local path. */
export function daemonMachineFactories(options: {
  routes: z.input<typeof DaemonMachineRoutesSchema>;
  allows(): boolean;
}): ConnectorFactories {
  const routes = DaemonMachineRoutesSchema.parse(options.routes);
  if (new Set(routes.map((route) => route.connectorId)).size !== routes.length)
    throw new Error("Duplicate machine binding");
  if (!routes.length) return {};
  return {
    imessage: async (source) => {
      const settings = IMessageSourceSettingsSchema.parse(source.settings);
      const route = routes.find(
        (value) =>
          value.connectorId === source.connectorId &&
          value.account === source.account &&
          value.credentialRef === source.credentialRef,
      );
      if (
        !route ||
        source.kind !== "imessage" ||
        source.ownerId !== "owner" ||
        source.scopeId !== "personal:owner"
      )
        throw new Error("Machine source binding denied");
      if (route.kind === "local") {
        if (
          settings.databasePath !== route.databasePath ||
          settings.machine ||
          (settings.sqliteBinary && settings.sqliteBinary !== route.sqliteBinary)
        )
          throw new Error("Local machine path binding denied");
        const original = createIMessageConnector({
          id: source.connectorId,
          accountId: source.account,
          databasePath: route.databasePath,
          sqliteBinary: route.sqliteBinary,
        });
        return {
          ...original,
          async readPage(input) {
            if (!options.allows()) throw new Error("Machine authorization revoked");
            const result = await original.readPage(input);
            if (!options.allows()) throw new Error("Machine authorization revoked");
            return result;
          },
        };
      }
      if (settings.machine !== route.machine || settings.databasePath || settings.sqliteBinary)
        throw new Error("Remote machine binding denied");
      const verify = async () => {
        const file = await open(route.executable, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          const stat = await file.stat();
          if (
            !stat.isFile() ||
            stat.size > 256 * 1024 * 1024 ||
            createHash("sha256")
              .update(await file.readFile())
              .digest("hex") !== route.sha256
          )
            throw new Error("Machine executable integrity failed");
        } finally {
          await file.close();
        }
      };
      const command = createAuthorizedCommandPort({
        authorize: options.allows,
        command: (method, args) => ({
          file: route.executable,
          args: [...route.args, Buffer.from(JSON.stringify({ method, args })).toString("base64")],
        }),
      });
      return createRemoteIMessageConnector({
        id: source.connectorId,
        account: source.account,
        port: {
          async call(method, args, signal) {
            if (!options.allows()) throw new Error("Machine authorization revoked");
            await verify();
            const result = await command.call(method, args, signal);
            await verify();
            return result;
          },
        },
      });
    },
  };
}
