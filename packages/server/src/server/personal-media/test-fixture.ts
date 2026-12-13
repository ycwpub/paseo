import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { openDaemonDatabase } from "../database/index.js";
import { personalMediaSchema } from "./schema.js";
import { PersonalMediaStore } from "./store.js";
import { RecordingService } from "./recordings.js";

export async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "paseo-personal-media-"));
  const db = openDaemonDatabase({
    path: join(dir, "media.sqlite"),
    modules: [personalMediaSchema],
    logger: pino({ level: "silent" }),
  });
  let now = "2026-12-12T08:00:00Z";
  const store = new PersonalMediaStore(db, () => now);
  const recordings = new RecordingService(store, join(dir, "files"));
  return {
    dir,
    db,
    store,
    recordings,
    clock: (value: string) => {
      now = value;
    },
    close: async () => {
      db.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
