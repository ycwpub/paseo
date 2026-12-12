import { readFile } from "node:fs/promises";
import path from "node:path";
import { companionStateSchema } from "../../shared/companion.js";

/** Read the same atomic authority as coordination; never reconstruct an absent request. */
export async function readTaskRequests(directory: string, agentId: string) {
  try {
    const state = companionStateSchema.parse(
      JSON.parse(await readFile(path.join(directory, "companion.json"), "utf8")),
    );
    return state.tasks
      .filter((task) => task.agentId === agentId)
      .flatMap((task) => task.requests ?? []);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
}
