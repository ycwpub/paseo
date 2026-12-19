import { z } from "zod";
import { PaseoProjectKnowledgeSchema } from "./project-knowledge-schema.js";
import {
  PaseoGitRepositoryResourceSchema,
  resolveGitRepositoryManagedPath,
} from "./project-git-resource.js";
import { ProjectCallPermissionsSchema } from "./project-call-permissions.js";

const TCP_PORT_RANGE_PATTERN = /^(\d{1,5})-(\d{1,5})$/;

export const PaseoServicePortAllocationSchema = z
  .object({
    range: z.string().trim().regex(TCP_PORT_RANGE_PATTERN).optional(),
    portScript: z.string().trim().min(1).optional(),
  })
  .refine(
    (value) => value.range !== undefined || value.portScript !== undefined,
    "Expected range or portScript",
  )
  .refine((value) => {
    if (!value.range) return true;
    const match = TCP_PORT_RANGE_PATTERN.exec(value.range);
    if (!match) return false;
    const start = Number(match[1]);
    const end = Number(match[2]);
    return start >= 1 && end <= 65_535 && start <= end;
  }, "Expected an inclusive TCP port range from 1-65535");
export type PaseoServicePortAllocation = z.infer<typeof PaseoServicePortAllocationSchema>;

export const DEFAULT_PASEO_WORKSPACE_DATA_DIRECTORY =
  "~/.paseo/projects/{{projectId}}/workspaces/{{workspaceId}}";
export const PREVIOUS_PASEO_WORKSPACE_DATA_DIRECTORY =
  "~/.paseo/{{projectId}}/workspaces/{{workspaceId}}";
export const LEGACY_PASEO_WORKSPACE_DATA_DIRECTORY = "~/.paseo/workspaces/{{workspaceId}}";

export const DEFAULT_PASEO_PROJECT_DIRECTORIES = {
  project: ["{{workspaceDirectory}}"],
  knowledge: [],
  indexSkill: [],
  workspaceData: [DEFAULT_PASEO_WORKSPACE_DATA_DIRECTORY],
} as const;

export type PaseoProjectDirectoryKey = keyof typeof DEFAULT_PASEO_PROJECT_DIRECTORIES;
export type PaseoProjectDirectoryMode = "single" | "multiple";

export const PaseoProjectDirectoryEntrySchema = z.union([
  z.string(),
  PaseoGitRepositoryResourceSchema,
  z
    .object({
      path: z.string(),
      enabled: z.boolean().optional(),
    })
    .passthrough(),
]);

export type PaseoProjectDirectoryEntry = z.infer<typeof PaseoProjectDirectoryEntrySchema>;

export type ResolvedPaseoProjectDirectoryEntry =
  | {
      type: "local-directory";
      path: string;
      enabled: boolean;
    }
  | {
      type: "git-repository";
      path: string;
      repository: string;
      branch?: string;
      directory?: string;
      enabled: boolean;
    };

export function resolvePaseoProjectDirectoryEntries(
  directories: PaseoProjectDirectories | null | undefined,
): Record<PaseoProjectDirectoryKey, ResolvedPaseoProjectDirectoryEntry[]> {
  const resolve = (
    entries: readonly PaseoProjectDirectoryEntry[],
  ): ResolvedPaseoProjectDirectoryEntry[] =>
    entries.map((entry) => {
      if (typeof entry === "string") {
        return { type: "local-directory", path: entry, enabled: true };
      }
      if (
        entry.type === "git-repository" &&
        "repository" in entry &&
        typeof entry.repository === "string"
      ) {
        const branch =
          "branch" in entry && typeof entry.branch === "string" ? entry.branch : undefined;
        const directory =
          "directory" in entry && typeof entry.directory === "string" ? entry.directory : undefined;
        return {
          type: "git-repository",
          path: resolveGitRepositoryManagedPath({
            repository: entry.repository,
            ...(directory ? { directory } : {}),
          }),
          repository: entry.repository,
          ...(branch ? { branch } : {}),
          ...(directory ? { directory } : {}),
          enabled: entry.enabled !== false,
        };
      }
      const entryPath = "path" in entry && typeof entry.path === "string" ? entry.path : "";
      return {
        type: "local-directory",
        path: entryPath,
        enabled: entry.enabled !== false,
      };
    });
  const knowledgeEntries = resolve([
    ...(directories?.knowledge ?? DEFAULT_PASEO_PROJECT_DIRECTORIES.knowledge),
    // COMPAT(projectReferenceDirectories): reference directories were merged into
    // knowledge directories in August 2026. Read legacy entries until they are
    // migrated by the Project settings form.
    ...(directories?.reference ?? []),
  ]);
  const knowledge = Array.from(
    knowledgeEntries
      .reduce((entries, entry) => {
        const key = entry.path.trim();
        if (!key) return entries;
        const current = entries.get(key);
        entries.set(key, {
          ...(current ?? entry),
          enabled: (current?.enabled ?? false) || entry.enabled,
        });
        return entries;
      }, new Map<string, ResolvedPaseoProjectDirectoryEntry>())
      .values(),
  );
  const workspaceData = resolve(
    directories?.workspaceData ?? DEFAULT_PASEO_PROJECT_DIRECTORIES.workspaceData,
  );
  for (const entry of workspaceData) {
    if (
      entry.path.trim() === PREVIOUS_PASEO_WORKSPACE_DATA_DIRECTORY ||
      entry.path.trim() === LEGACY_PASEO_WORKSPACE_DATA_DIRECTORY
    ) {
      entry.path = DEFAULT_PASEO_WORKSPACE_DATA_DIRECTORY;
    }
  }
  return {
    project: resolve(directories?.project ?? DEFAULT_PASEO_PROJECT_DIRECTORIES.project),
    knowledge,
    indexSkill: resolve(directories?.indexSkill ?? DEFAULT_PASEO_PROJECT_DIRECTORIES.indexSkill),
    workspaceData,
  };
}

export function resolvePaseoProjectDirectoryValues(
  directories: PaseoProjectDirectories | null | undefined,
): Record<PaseoProjectDirectoryKey, string[]> {
  return Object.fromEntries(
    Object.entries(resolvePaseoProjectDirectoryEntries(directories)).map(([key, entries]) => [
      key,
      entries.filter((entry) => entry.enabled).map((entry) => entry.path),
    ]),
  ) as Record<PaseoProjectDirectoryKey, string[]>;
}

export function normalizeLifecycleCommands(commands: unknown): string[] {
  if (typeof commands === "string") {
    return commands.trim().length > 0 ? [commands] : [];
  }
  if (!Array.isArray(commands)) {
    return [];
  }
  return commands.filter((command): command is string => {
    return typeof command === "string" && command.trim().length > 0;
  });
}

export const PaseoLifecycleCommandRawSchema = z.union([z.string(), z.array(z.string())]);

export const PaseoScriptEntryRawSchema = z
  .object({
    type: z.unknown().optional(),
    command: z.unknown().optional(),
    port: z.unknown().optional(),
  })
  .passthrough();

export const PaseoWorktreeConfigRawSchema = z
  .object({
    setup: PaseoLifecycleCommandRawSchema.optional(),
    teardown: PaseoLifecycleCommandRawSchema.optional(),
    // Checked by WorktreeConfigSchema, where an invalid value falls back to the default, so it
    // never stops paseo.json from being edited or sent to the app.
    teardownTimeoutMs: z.unknown().optional(),
    terminals: z.unknown().optional(),
    servicePorts: PaseoServicePortAllocationSchema.optional(),
  })
  .passthrough();

export const PaseoMetadataGenerationEntrySchema = z
  .object({
    instructions: z.string().optional(),
  })
  .passthrough()
  .catch({});

export const PaseoMetadataGenerationSchema = z
  .object({
    title: PaseoMetadataGenerationEntrySchema.optional(),
    branchName: PaseoMetadataGenerationEntrySchema.optional(),
    commitMessage: PaseoMetadataGenerationEntrySchema.optional(),
    pullRequest: PaseoMetadataGenerationEntrySchema.optional(),
  })
  // COMPAT(projectMetadataAgentTitle): `agentTitle` project metadata prompts were removed
  // in v0.1.96; keep legacy paseo.json parseable until 2026-12-16.
  .passthrough()
  .catch({});

export const PaseoProjectDirectoriesSchema = z
  .object({
    project: z.array(PaseoProjectDirectoryEntrySchema).optional(),
    // Legacy input only. Canonical writers merge these entries into `knowledge`.
    reference: z.array(PaseoProjectDirectoryEntrySchema).optional(),
    knowledge: z.array(PaseoProjectDirectoryEntrySchema).optional(),
    indexSkill: z.array(PaseoProjectDirectoryEntrySchema).optional(),
    workspaceData: z.array(PaseoProjectDirectoryEntrySchema).optional(),
  })
  .passthrough();

export const PaseoProjectIndexSkillSchema = z
  .object({
    autoGenerate: z.boolean().optional(),
    updateIntervalMinutes: z.number().int().positive().nullable().optional(),
  })
  .passthrough();

export const PaseoInstructionTemplateSchema = z
  .object({
    id: z.string().trim().min(1),
    name: z.string().trim().min(1),
    description: z.string().optional(),
    content: z.string(),
  })
  .passthrough();

export const PaseoProjectLarkGroupSchema = z
  .object({
    id: z.string().trim().min(1),
    botId: z.string().trim().min(1),
    chatId: z.string().trim().min(1),
    enabled: z.boolean().optional(),
    messageLimit: z.number().int().positive().max(200).optional(),
  })
  .passthrough();

export const PaseoProjectConfigSchema = z
  .object({
    // Optional on the wire so older Project configs and app/daemon pairs remain readable.
    autoArchive: z
      .object({
        enabled: z.boolean(),
        days: z.number().int().min(0),
        action: z.enum(["archive", "delete"]).optional(),
      })
      .passthrough()
      .optional(),
    directoryMode: z.enum(["single", "multiple"]).optional(),
    directories: PaseoProjectDirectoriesSchema.optional(),
    knowledge: PaseoProjectKnowledgeSchema.optional(),
    indexSkill: PaseoProjectIndexSkillSchema.optional(),
    variables: z.record(z.string(), z.string()).optional(),
    instructionTemplates: z.array(PaseoInstructionTemplateSchema).optional(),
    larkGroups: z.array(PaseoProjectLarkGroupSchema).optional(),
    // Project-level quiet completion: finished/error agents do not raise attention (Dock bounce or badges).
    quietCompletion: z.boolean().optional(),
    permissions: ProjectCallPermissionsSchema.optional(),
    // COMPAT(projectLarkDocuments): legacy Project links are migrated into
    // knowledge.general cloud documents when saved. Keep old configs parseable
    // until 2027-02-20.
    larkDocumentLinks: z.array(z.string()).optional(),
  })
  .passthrough();

export const PaseoConfigRawSchema = z
  .object({
    worktree: PaseoWorktreeConfigRawSchema.optional(),
    scripts: z.record(z.string(), PaseoScriptEntryRawSchema).optional(),
    metadataGeneration: PaseoMetadataGenerationSchema.optional(),
    project: PaseoProjectConfigSchema.optional(),
  })
  .passthrough();

// Node timers can't wait longer than this; a longer delay fires at once.
const MAX_TIMER_DELAY_MS = 2_147_483_647;

export const WorktreeConfigSchema = PaseoWorktreeConfigRawSchema.extend({
  setup: z.unknown().optional().transform(normalizeLifecycleCommands),
  teardown: z.unknown().optional().transform(normalizeLifecycleCommands),
  // Its own catch, so an invalid limit doesn't drop the commands with the rest of the worktree.
  teardownTimeoutMs: z
    .number()
    .int()
    .positive()
    .max(MAX_TIMER_DELAY_MS)
    .optional()
    .catch(undefined),
})
  .passthrough()
  .catch({ setup: [], teardown: [] });

export const ScriptEntrySchema = PaseoScriptEntryRawSchema.catch({});

export const PaseoConfigSchema = PaseoConfigRawSchema.extend({
  worktree: WorktreeConfigSchema.optional(),
  scripts: z.record(z.string(), ScriptEntrySchema).optional().catch({}),
  metadataGeneration: PaseoMetadataGenerationSchema.optional(),
  project: PaseoProjectConfigSchema.optional(),
})
  .passthrough()
  .catch({});

export const PaseoConfigRevisionSchema = z.object({
  mtimeMs: z.number(),
  size: z.number(),
});

export const ProjectConfigRpcErrorSchema = z.discriminatedUnion("code", [
  z.object({ code: z.literal("project_not_found") }),
  z.object({ code: z.literal("invalid_project_config") }),
  z.object({
    code: z.literal("stale_project_config"),
    currentRevision: PaseoConfigRevisionSchema.nullable(),
  }),
  z.object({ code: z.literal("write_failed") }),
]);

export type PaseoScriptEntryRaw = z.infer<typeof PaseoScriptEntryRawSchema>;
export type PaseoMetadataGenerationEntry = z.infer<typeof PaseoMetadataGenerationEntrySchema>;
export type PaseoMetadataGeneration = z.infer<typeof PaseoMetadataGenerationSchema>;
export type PaseoProjectDirectories = z.infer<typeof PaseoProjectDirectoriesSchema>;
export type PaseoProjectIndexSkill = z.infer<typeof PaseoProjectIndexSkillSchema>;
export type PaseoInstructionTemplate = z.infer<typeof PaseoInstructionTemplateSchema>;
export type PaseoProjectLarkGroup = z.infer<typeof PaseoProjectLarkGroupSchema>;
export type PaseoProjectConfig = z.infer<typeof PaseoProjectConfigSchema>;
export type PaseoConfigRaw = z.infer<typeof PaseoConfigRawSchema>;
export type PaseoConfig = z.infer<typeof PaseoConfigSchema>;
export type PaseoConfigRevision = z.infer<typeof PaseoConfigRevisionSchema>;
export type ProjectConfigRpcError = z.infer<typeof ProjectConfigRpcErrorSchema>;
