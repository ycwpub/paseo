import {
  resolvePaseoProjectDirectoryEntries,
  resolvePaseoProjectDirectoryValues,
  type PaseoProjectConfig,
  type PaseoProjectDirectoryKey,
} from "@getpaseo/protocol/paseo-config-schema";
import { resolveGitRepositoryManagedPath } from "@getpaseo/protocol/project-git-resource";
import { isAbsolutePath } from "./path";

export const PROJECT_RESOURCE_DIRECTORY_KEYS = [
  "project",
  "knowledge",
  "indexSkill",
  "workspaceData",
] as const satisfies readonly PaseoProjectDirectoryKey[];

export interface ProjectResourceDirectoryContext {
  projectId: string;
  projectName: string;
  projectRoot: string;
  workspaceId: string;
  workspaceName: string;
  workspaceDirectory: string;
}

export type ResolvedProjectResourceDirectories = Record<PaseoProjectDirectoryKey, string[]>;

const AI_KNOWLEDGE_DIRECTORY_NAMES = [".agents", ".agent", ".claude", ".codex", ".trae"] as const;

export function formatProjectResourceDirectoryPath(value: string): string {
  return value.replace(/([\\/])/gu, "$1\u200B");
}

function replaceVariables(value: string, variables: Readonly<Record<string, string>>): string {
  return value.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/gu, (match, name: string) => {
    return variables[name] ?? match;
  });
}

function normalizeHomePrefix(value: string): string {
  return value === "～" || value.startsWith("～/") || value.startsWith("～\\")
    ? `~${value.slice(1)}`
    : value;
}

function normalizeHostPath(value: string): string {
  const slashPath = normalizeHomePrefix(value).replace(/\\/gu, "/");
  if (slashPath === "~") return "~";
  const homeRelative = slashPath.startsWith("~/");
  const driveMatch = /^([A-Za-z]:)(\/.*)?$/u.exec(slashPath);
  let prefix = homeRelative ? "~/" : "/";
  if (!homeRelative && driveMatch) {
    prefix = `${driveMatch[1]}/`;
  } else if (!homeRelative && slashPath.startsWith("//")) {
    prefix = "//";
  }
  let body = slashPath.replace(/^\/+/u, "");
  if (homeRelative) {
    body = slashPath.slice(2);
  } else if (driveMatch) {
    body = (driveMatch[2] ?? "").replace(/^\/+/u, "");
  }
  const segments: string[] = [];
  for (const segment of body.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return `${prefix}${segments.join("/")}`.replace(/\/$/u, "") || prefix;
}

function resolveHostPath(projectRoot: string, value: string): string | null {
  const trimmed = normalizeHomePrefix(value.trim());
  if (!trimmed) return null;
  if (trimmed === "~" || trimmed.startsWith("~/")) {
    return trimmed.replace(/\\/gu, "/").replace(/\/+$/u, "");
  }
  if (isAbsolutePath(trimmed)) return normalizeHostPath(trimmed);
  return normalizeHostPath(`${projectRoot.replace(/[\\/]+$/u, "")}/${trimmed}`);
}

function resolveProjectResourceDirectoryList(
  input: {
    projectConfig: PaseoProjectConfig | null | undefined;
    context: ProjectResourceDirectoryContext;
  },
  values: readonly string[],
  projectRoot = input.context.projectRoot,
): string[] {
  const variables = {
    ...input.projectConfig?.variables,
    ...input.context,
  };
  return Array.from(
    new Set(
      values.flatMap((entry) => {
        const path = resolveHostPath(projectRoot, replaceVariables(entry, variables));
        return path ? [path] : [];
      }),
    ),
  );
}

export function resolveConfiguredProjectDirectories(input: {
  projectConfig: PaseoProjectConfig | null | undefined;
  context: ProjectResourceDirectoryContext;
}): string[] {
  const configuredPaths = resolvePaseoProjectDirectoryEntries(input.projectConfig?.directories)
    .project.filter((entry) => entry.enabled)
    .map((entry) => entry.path);
  const projectRoot =
    (input.projectConfig?.directoryMode ?? "single") === "single"
      ? input.context.workspaceDirectory || input.context.projectRoot
      : input.context.projectRoot;
  return resolveProjectResourceDirectoryList(input, configuredPaths, projectRoot);
}

export function resolveProjectResourceDirectories(input: {
  projectConfig: PaseoProjectConfig | null | undefined;
  context: ProjectResourceDirectoryContext;
}): ResolvedProjectResourceDirectories {
  const configured = resolvePaseoProjectDirectoryValues(input.projectConfig?.directories);
  const variables = {
    ...input.projectConfig?.variables,
    ...input.context,
  };
  const project = resolveProjectResourceDirectoryList(input, configured.project);
  const resourceRoot =
    (input.projectConfig?.directoryMode ?? "single") === "single" && project[0]
      ? project[0]
      : input.context.projectRoot;
  const resolveResourceList = (values: readonly string[]) =>
    resolveProjectResourceDirectoryList(input, values, resourceRoot);
  const configuredKnowledge = resolveResourceList(configured.knowledge);
  const configuredGeneralKnowledge = resolveResourceList(
    (input.projectConfig?.knowledge?.general ?? [])
      .filter(
        (resource) =>
          resource.enabled !== false &&
          (resource.type === "local-directory" || resource.type === "git-repository"),
      )
      .map((resource) =>
        resource.type === "git-repository"
          ? resolveGitRepositoryManagedPath({
              repository: resource.source,
              ...(resource.directory ? { directory: resource.directory } : {}),
            })
          : resource.source,
      ),
  );
  const automaticKnowledge =
    (input.projectConfig?.directoryMode ?? "single") === "single" && project[0]
      ? AI_KNOWLEDGE_DIRECTORY_NAMES.map((name) =>
          normalizeHostPath(`${project[0]!.replace(/[\\/]+$/u, "")}/${name}`),
        )
      : [];
  const workspaceData = Array.from(
    new Set(
      configured.workspaceData.flatMap((entry) => {
        const root = resolveHostPath(input.context.projectRoot, replaceVariables(entry, variables));
        if (!root) return [];
        return [
          entry.includes("{{workspaceId}}")
            ? root
            : normalizeHostPath(`${root}/${input.context.workspaceId}`),
        ];
      }),
    ),
  );
  return {
    project: project.length > 0 ? project : [normalizeHostPath(input.context.workspaceDirectory)],
    knowledge: Array.from(
      new Set([...configuredKnowledge, ...configuredGeneralKnowledge, ...automaticKnowledge]),
    ),
    indexSkill: resolveResourceList(configured.indexSkill),
    workspaceData,
  };
}
