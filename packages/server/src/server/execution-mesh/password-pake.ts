import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { DaemonDatabase } from "../database/index.js";
import { MeshIdSchema } from "../../../../protocol/src/execution-mesh.js";
import { ExtensionDigestSchema } from "../../../../protocol/src/extension-compatibility.js";
import { deadline } from "./service.js";

export const OPAQUE_SUITE = "opaque-ristretto255-sha512-argon2id-v1";
const bytes = z
  .string()
  .min(4)
  .max(32768)
  .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/);
const credentialSchema = z
  .object({
    principal: MeshIdSchema,
    revision: z.number().int().positive(),
    record: bytes,
    keys: bytes,
  })
  .strict();
export interface OpaqueLibraryPort {
  suite: typeof OPAQUE_SUITE;
  library: "github.com/bytemare/opaque@v0.18.0";
  begin(input: {
    keys: string;
    record: string;
    credentialId: string;
    message: string;
    serverIdentity: string;
    clientIdentity: "persona-client";
  }): Promise<{ message: string; state: string }>;
  finish(input: { message: string; state: string }): Promise<boolean>;
}
interface Flow {
  id: string;
  credential: string;
  principal: string;
  revision: number;
  state: string | null;
  phase: string;
  expires: number;
  at: number;
}
/** Admission and one-use receipts only. All PAKE math is delegated to the pinned RFC 9807 library. */
export class PasswordPakeBroker {
  private readonly now: () => number;
  constructor(
    private readonly options: {
      database: DaemonDatabase;
      hubId: string;
      pin: string;
      port: OpaqueLibraryPort;
      resolve: (credentialId: string) => z.infer<typeof credentialSchema> | undefined;
      now?: () => number;
    },
  ) {
    MeshIdSchema.parse(options.hubId);
    ExtensionDigestSchema.parse(options.pin);
    if (
      options.port.suite !== OPAQUE_SUITE ||
      options.port.library !== "github.com/bytemare/opaque@v0.18.0"
    )
      throw new Error("Vetted OPAQUE implementation required");
    this.now = options.now ?? Date.now;
  }
  async start(input: { credentialId: string; message: string }) {
    const request = z.object({ credentialId: MeshIdSchema, message: bytes }).strict().parse(input);
    const credential = credentialSchema.parse(this.options.resolve(request.credentialId));
    const session = randomUUID(),
      at = this.now();
    this.options.database.write((sql) => {
      sql.run(
        "UPDATE execution_mesh_pake SET phase='expired',state=NULL WHERE expires<=? AND phase IN ('starting','ready')",
        at,
      );
      if (
        sql.get<{ n: number }>("SELECT count(*) n FROM execution_mesh_pake")!.n >= 10000 ||
        sql.get<{ n: number }>(
          "SELECT count(*) n FROM execution_mesh_pake WHERE phase IN ('starting','ready')",
        )!.n >= 128 ||
        sql.get<{ n: number }>(
          "SELECT count(*) n FROM execution_mesh_pake WHERE credential=? AND at>?",
          request.credentialId,
          at - 60000,
        )!.n >= 5
      )
        throw new Error("PAKE admission/rate limit");
      sql.run(
        "INSERT INTO execution_mesh_pake(id,credential,principal,revision,phase,expires,at) VALUES (?,?,?,?,'starting',?,?)",
        session,
        request.credentialId,
        credential.principal,
        credential.revision,
        at + 30000,
        at,
      );
    });
    try {
      const identity = `persona-hub:${this.options.hubId}`;
      const response = z
        .object({ message: bytes, state: bytes })
        .strict()
        .parse(
          await deadline(
            this.options.port.begin({
              keys: credential.keys,
              record: credential.record,
              credentialId: request.credentialId,
              message: request.message,
              serverIdentity: identity,
              clientIdentity: "persona-client",
            }),
            10000,
          ),
        );
      this.options.database.write((sql) => {
        if (
          !sql.run(
            "UPDATE execution_mesh_pake SET phase='ready',state=? WHERE id=? AND phase='starting' AND expires>?",
            response.state,
            session,
            this.now(),
          ).changes
        )
          throw new Error("PAKE exchange expired");
      });
      return {
        session,
        message: response.message,
        identity,
        suite: OPAQUE_SUITE,
        pin: this.options.pin,
      };
    } catch (error) {
      this.options.database.write((sql) =>
        sql.run("UPDATE execution_mesh_pake SET phase='consumed',state=NULL WHERE id=?", session),
      );
      throw error;
    }
  }
  async finish(input: { session: string; message: string; pin: string }) {
    const request = z
      .object({ session: MeshIdSchema, message: bytes, pin: ExtensionDigestSchema })
      .strict()
      .parse(input);
    if (request.pin !== this.options.pin) throw new Error("PAKE host pin denied");
    const flow = this.options.database.write((sql) => {
      const current = sql.get<Flow>(
        "SELECT * FROM execution_mesh_pake WHERE id=?",
        request.session,
      );
      if (!current || current.phase !== "ready" || !current.state || current.expires <= this.now())
        throw new Error("PAKE expired or consumed");
      sql.run(
        "UPDATE execution_mesh_pake SET phase='consumed',state=NULL WHERE id=?",
        request.session,
      );
      return current;
    });
    const before = this.options.resolve(flow.credential);
    if (before?.revision !== flow.revision || before.principal !== flow.principal)
      throw new Error("PAKE credential revision changed");
    if (
      !(await deadline(
        this.options.port.finish({ message: request.message, state: flow.state! }),
        10000,
      ))
    )
      throw new Error("PAKE proof denied");
    const after = this.options.resolve(flow.credential);
    if (
      after?.revision !== flow.revision ||
      after.principal !== flow.principal ||
      flow.expires <= this.now()
    )
      throw new Error("PAKE credential revision/expiry changed");
    return {
      principal: flow.principal,
      hubId: this.options.hubId,
      pin: this.options.pin,
      proofId: flow.id,
    };
  }
}
