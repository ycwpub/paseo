import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import pino from "pino";
import { expect, test } from "vitest";
import { openDaemonDatabase } from "../database/index.js";
import { PersonaParityRuntime, personaParitySchemas } from "./runtime.js";
import { existingMediaEffects } from "./media-effects.js";

test("media reuses provider, validates original citations, persists tasks and voice artifacts, not delivery", async () => {
  const root = await mkdtemp(join(tmpdir(), "persona-media-effects-"));
  const database = openDaemonDatabase({
    path: join(root, "daemon.db"),
    modules: personaParitySchemas,
    logger: pino({ level: "silent" }),
  });
  let allowed = true,
    badCitation = false,
    syntheses = 0;
  const runtime = new PersonaParityRuntime({ database, root });
  const effects = existingMediaEffects({
    root,
    database,
    tasks: runtime.tasks,
    assertAuthorized: () => {
      if (!allowed) throw new Error("revoked");
    },
    resolveSummary: async () => ({
      model: "deterministic",
      infer: async (request) => {
        expect(request.functions).toBeUndefined();
        return JSON.stringify({
          summary: "Original source",
          citations: [{ recordingId: "recording", sequence: badCitation ? 999 : 1 }],
          actions: ["Review source"],
        });
      },
    }),
    resolveTts: () => ({
      synthesizeSpeech: async () => {
        syntheses++;
        return {
          stream: Readable.from([Buffer.from("actual-provider-audio")]),
          format: "wav",
        };
      },
    }),
  });
  try {
    const note = await effects.reviews.summarize!({
      ownerId: "owner",
      key: "summary-1",
      kind: "day",
      lines: [{ recordingId: "recording", sequence: 1, text: "Original source" }],
    });
    expect(note.citations).toEqual([{ recordingId: "recording", sequence: 1 }]);
    badCitation = true;
    await expect(
      effects.reviews.summarize!({
        ownerId: "owner",
        key: "summary-2",
        kind: "day",
        lines: [{ recordingId: "recording", sequence: 1, text: "Original source" }],
      }),
    ).rejects.toThrow(/citation/);
    const action = {
      ownerId: "owner",
      key: "action-1",
      title: "Review source",
    };
    const receipt = await effects.reviews.confirmAction!(action);
    expect(await effects.reviews.confirmAction!(action)).toEqual(receipt);
    expect(runtime.tasks.listTodos({ ownerId: "owner" })).toHaveLength(1);
    await expect(effects.reviews.confirmAction!({ ...action, title: "Changed" })).rejects.toThrow(
      /changed/,
    );
    const voice = { ownerId: "owner", key: "voice-1", text: "Review source" };
    const audio = await effects.reviews.voice!(voice);
    expect(await readFile(fileURLToPath(audio.receiptId), "utf8")).toBe("actual-provider-audio");
    expect(await effects.reviews.voice!(voice)).toEqual(audio);
    expect(syntheses).toBe(1);
    expect(effects.reviews.schedule).toBeUndefined();
    allowed = false;
    await expect(effects.reviews.confirmAction!(action)).rejects.toThrow(/revoked/);
    await expect(effects.reviews.voice!(voice)).rejects.toThrow(/revoked/);
  } finally {
    await runtime.close();
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});
