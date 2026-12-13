import { expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import pino from "pino";
import { openDaemonDatabase } from "../database/index.js";
import { ExecutionMeshSchemaModule } from "./schema.js";
import { PasswordPakeBroker, OPAQUE_SUITE, type OpaqueLibraryPort } from "./password-pake.js";

it("consumes an OPAQUE exchange once across SQLite connections and rejects expired/rotated credentials", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-pake-"));
  const file = path.join(root, "state.sqlite");
  const options = {
    path: file,
    modules: [ExecutionMeshSchemaModule],
    logger: pino({ level: "silent" }),
  };
  const db = openDaemonDatabase(options),
    second = openDaemonDatabase(options);
  let now = 1000;
  let revision = 1;
  let verified = 0;
  const pin = `sha256:${"a".repeat(64)}`;
  const port: OpaqueLibraryPort = {
    suite: OPAQUE_SUITE,
    library: "github.com/bytemare/opaque@v0.18.0",
    begin: async () => ({ message: "a2Uy", state: "bWFj" }),
    finish: async () => {
      verified++;
      return true;
    },
  };
  const common = {
    hubId: "hub",
    pin,
    now: () => now,
    resolve: () => ({ principal: "alice", revision, record: "cmVjb3Jk", keys: "a2V5cw==" }),
    port,
  };
  const broker = new PasswordPakeBroker({ ...common, database: db }),
    competitor = new PasswordPakeBroker({ ...common, database: second });
  try {
    const offer = await broker.start({ credentialId: "owner", message: "a2Ux" });
    expect(offer).toMatchObject({ suite: OPAQUE_SUITE, identity: "persona-hub:hub", pin });
    const outcomes = await Promise.allSettled([
      broker.finish({ session: offer.session, message: "a2Uz", pin }),
      competitor.finish({ session: offer.session, message: "a2Uz", pin }),
    ]);
    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    expect(verified).toBe(1);
    const expired = await broker.start({ credentialId: "owner", message: "a2Ux" });
    now += 30001;
    await expect(broker.finish({ session: expired.session, message: "a2Uz", pin })).rejects.toThrow(
      /expired|consumed/i,
    );
    const rotated = await broker.start({ credentialId: "owner", message: "a2Ux" });
    revision++;
    await expect(broker.finish({ session: rotated.session, message: "a2Uz", pin })).rejects.toThrow(
      /revision/i,
    );
    expect(verified).toBe(1);
  } finally {
    second.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
