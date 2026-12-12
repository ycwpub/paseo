import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

export function isWorkbenchCompanionProtected(
  source?: { metadata?: Record<string, unknown> } | null,
): boolean {
  const value = source?.metadata?.["agent-dock-workbench.companion"];
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { protected?: unknown }).protected === true
  );
}

const archiveAuthority = z.object({
  version: z.literal(1),
  mainAgentId: z.string().min(1).optional(),
  companions: z.array(
    z.object({
      agentId: z.string().min(1),
      state: z.enum(["active", "released", "retired", "aborted"]),
    }),
  ),
});

/** Read on every admission: metadata can lag adoption, release, or confirmed retirement. */
export async function assertWorkbenchArchiveAllowed(
  paseoHome: string | undefined,
  agents: readonly { id: string; metadata?: Record<string, unknown> }[],
): Promise<void> {
  let authority: z.infer<typeof archiveAuthority> | undefined;
  if (paseoHome) {
    try {
      authority = archiveAuthority.parse(
        JSON.parse(
          await readFile(
            join(paseoHome, "plugin-settings", "agent-dock-workbench", "data", "companion.json"),
            "utf8",
          ),
        ),
      );
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
        throw new Error("Cannot verify companion archive authority", { cause: error });
    }
  }
  const protectedAgent = agents.find((agent) =>
    authority
      ? authority.mainAgentId === agent.id ||
        authority.companions.some((item) => item.agentId === agent.id && item.state === "active")
      : isWorkbenchCompanionProtected(agent),
  );
  if (protectedAgent)
    throw new Error(
      `Active companion ${protectedAgent.id} is protected; release or retire it first`,
    );
}
