import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { Logger } from "pino";
import {
  DEFAULT_PASEO_WORKSPACE_DATA_DIRECTORY,
  PaseoConfigSchema,
  resolvePaseoProjectDirectoryValues,
  type PaseoProjectConfig,
} from "@getpaseo/protocol/paseo-config-schema";
import { resolveGitRepositoryManagedPath } from "@getpaseo/protocol/project-git-resource";
import type { AgentSessionConfig } from "../agent/agent-sdk-types.js";
import { normalizeWritableProjectDirectories } from "../agent/project-directory-access.js";
import type { ProjectAwareAgentSessionConfig } from "../agent/project-directory-agent-config.js";
import { composeSystemPromptParts } from "../agent/system-prompt.js";
import type {
  PersistedProjectRecord,
  PersistedWorkspaceRecord,
  ProjectRegistry,
  WorkspaceRegistry,
} from "../workspace-registry.js";
import { readPaseoConfigJson } from "../../utils/paseo-config-file.js";
import { readProjectConfigForProject } from "./project-config-storage.js";
import {
  buildProjectKnowledgePrompt,
  EMPTY_PROJECT_KNOWLEDGE,
  type ResolvedProjectKnowledge,
} from "./project-knowledge-context.js";
import {
  ensureManagedProjectStorageRoot,
  ensureManagedWorkspacePath,
  resolveManagedWorkspacePath,
  resolveProjectPath as resolveProjectStoragePath,
} from "./project-storage-paths.js";
import {
  buildProjectLarkContextPrompt,
  readProjectLarkContextSnapshots,
} from "./project-lark-context.js";
import type { CloudDocumentCacheService } from "../knowledge/cloud-cache/service.js";
import type { CloudDocumentAuthenticationIssue } from "../knowledge/cloud-cache/types.js";
import { resolveProjectKnowledgeWithCloudCache } from "./project-cloud-knowledge-context.js";
import { mergeProjectKnowledge } from "./project-knowledge-inheritance.js";
import { loadParentProjectKnowledge } from "./project-parent-context.js";
import {
  buildProjectRepositoryClassificationPrompt,
  reconcileManagedProjectRepositories,
} from "./project-repository-classification.js";
import { syncProjectGitResources } from "./project-git-resource-sync.js";
import { projectPathExists } from "./project-filesystem.js";

export interface ResolvedProjectDirectories {
  project: string[];
  knowledge: string[];
  indexSkill: string[];
  workspaceData: string[];
}

export interface ProjectAgentContext {
  project: PersistedProjectRecord;
  workspace: PersistedWorkspaceRecord;
  directories: ResolvedProjectDirectories;
  knowledge: ResolvedProjectKnowledge;
  variables: Record<string, string>;
  prompt: string;
  authIssues: CloudDocumentAuthenticationIssue[];
}

const AI_KNOWLEDGE_DIRECTORY_NAMES = [".agents", ".agent", ".claude", ".codex", ".trae"] as const;

function replaceVariables(value: string, variables: Record<string, string>): string {
  return value.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/gu, (match, name: string) => {
    return variables[name] ?? match;
  });
}

function resolvePathList(
  projectRoot: string,
  values: readonly string[] | undefined,
  variables: Record<string, string>,
): string[] {
  return Array.from(
    new Set(
      (values ?? [])
        .map((value) => replaceVariables(value.trim(), variables))
        .filter(Boolean)
        .map((value) => resolveProjectPath(projectRoot, value)),
    ),
  );
}

function resolveProjectPath(projectRoot: string, value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith(`~${path.sep}`) || value.startsWith("~/")) {
    return path.resolve(homedir(), value.slice(2));
  }
  return path.isAbsolute(value) ? path.resolve(value) : path.resolve(projectRoot, value);
}

export async function resolveProjectDirectories(input: {
  projectId: string;
  projectRoot: string;
  projectDirectory?: string;
  workspaceId: string;
  workspaceDirectory: string;
  projectConfig: PaseoProjectConfig | undefined;
  paseoHome?: string;
  variables?: Record<string, string>;
}): Promise<ResolvedProjectDirectories> {
  const variables = {
    ...input.variables,
    projectId: input.projectId,
    projectRoot: input.projectRoot,
    workspaceId: input.workspaceId,
    workspaceDirectory: input.workspaceDirectory,
  };
  const resourceRoot = input.projectDirectory ?? input.projectRoot;
  const directoryValues = resolvePaseoProjectDirectoryValues(input.projectConfig?.directories);
  const configuredProject = resolvePathList(resourceRoot, directoryValues.project, variables);
  const configuredKnowledge = resolvePathList(resourceRoot, directoryValues.knowledge, variables);
  const configuredGeneralKnowledge = resolvePathList(
    resourceRoot,
    input.projectConfig?.knowledge?.general
      ?.filter(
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
    variables,
  );
  let automaticKnowledge: string[] = [];
  if ((input.projectConfig?.directoryMode ?? "single") === "single" && configuredProject[0]) {
    automaticKnowledge = AI_KNOWLEDGE_DIRECTORY_NAMES.map((name) =>
      path.join(configuredProject[0]!, name),
    );
  }
  const knowledge = Array.from(
    new Set([
      ...configuredKnowledge,
      ...configuredGeneralKnowledge,
      ...(
        await Promise.all(
          automaticKnowledge.map(async (entry) =>
            (await projectPathExists(entry)) ? [entry] : [],
          ),
        )
      ).flat(),
    ]),
  );
  const workspaceData = Array.from(
    new Set(
      directoryValues.workspaceData.flatMap((rawValue) => {
        if (input.paseoHome && rawValue.trim() === DEFAULT_PASEO_WORKSPACE_DATA_DIRECTORY) {
          return [resolveManagedWorkspacePath(input.paseoHome, input.projectId, input.workspaceId)];
        }
        const value = replaceVariables(rawValue.trim(), variables);
        if (!value) return [];
        const root = resolveProjectPath(resourceRoot, value);
        return [rawValue.includes("{{workspaceId}}") ? root : path.join(root, input.workspaceId)];
      }),
    ),
  );

  let projectDirectories: string[];
  if (input.projectConfig?.directoryMode === "multiple") {
    projectDirectories = Array.from(
      new Set([path.resolve(input.projectRoot), ...configuredProject]),
    );
  } else if (configuredProject.length > 0) {
    projectDirectories = configuredProject;
  } else {
    projectDirectories = [path.resolve(input.workspaceDirectory)];
  }

  return {
    project: projectDirectories,
    knowledge,
    indexSkill: resolvePathList(resourceRoot, directoryValues.indexSkill, variables),
    workspaceData,
  };
}

function formatDirectoryList(values: readonly string[]): string {
  return values.length > 0 ? values.map((value) => `- ${value}`).join("\n") : "- None configured";
}

export function buildProjectContextPrompt(input: {
  projectId: string;
  projectName: string;
  projectRoot: string;
  workspaceId: string;
  workspaceDirectory: string;
  directories: ResolvedProjectDirectories;
  knowledge?: ResolvedProjectKnowledge;
  pluginProjectPrompt?: string;
  substituteProjectPrompt?: string;
  larkContextPrompt?: string;
}): string {
  const indexInstructions =
    input.directories.indexSkill.length > 0
      ? [
          "Before broad filesystem exploration, read the applicable SKILL.md files in the index Skill directories. Use those indexes to locate relevant project and knowledge files quickly.",
          formatDirectoryList(input.directories.indexSkill),
        ].join("\n")
      : "No index Skill is configured. Inspect the Project and general knowledge directories directly.";

  return [
    "<paseo_project_context>",
    `Project ID: ${input.projectId}`,
    `Project name: ${input.projectName}`,
    `Workspace ID: ${input.workspaceId}`,
    `Primary working directory: ${input.workspaceDirectory}`,
    "The Project path is host-managed storage for Project configuration and Project-owned files. Project directories are writable source directories. A multiple-directory Project includes its private Project path plus its configured code directories. Read and modify the directory appropriate to the task; do not assume the primary working directory is the only writable directory.",
    "",
    "Project directories (read on demand; do not load everything unless needed):",
    formatDirectoryList(input.directories.project),
    "",
    "General knowledge directories (read on demand; protected by default):",
    formatDirectoryList(input.directories.knowledge),
    input.directories.knowledge.length > 0
      ? [
          "Read only the files relevant to the current task and decide whether their guidance applies.",
          "By default, you MUST NOT create, modify, rename, move, or delete content in knowledge directories.",
          "If a path is also listed as a Project directory, the writable Project directory classification takes precedence.",
          "You may update knowledge content only when the user explicitly asks to update Project knowledge in the current conversation. A request to change product code or ordinary documentation is not permission to change knowledge.",
          "When explicitly authorized, change only the knowledge files needed for that request.",
        ].join(" ")
      : "No additional knowledge directory is configured.",
    "",
    "Index Skill:",
    indexInstructions,
    "",
    "Workspace data directories (use these for resumable process notes, review artifacts, and outputs):",
    formatDirectoryList(input.directories.workspaceData),
    input.directories.workspaceData.length > 0
      ? "Record durable progress and important outputs here so interrupted work can be reviewed and continued."
      : "No dedicated workspace data directory is configured.",
    "</paseo_project_context>",
    buildProjectRepositoryClassificationPrompt(input.projectRoot),
    buildProjectKnowledgePrompt({
      generalDirectories: input.directories.knowledge,
      knowledge: input.knowledge ?? EMPTY_PROJECT_KNOWLEDGE,
    }),
    ...(input.pluginProjectPrompt ? [input.pluginProjectPrompt] : []),
    ...(input.substituteProjectPrompt ? [input.substituteProjectPrompt] : []),
    ...(input.larkContextPrompt ? [input.larkContextPrompt] : []),
  ].join("\n");
}

async function readProjectConfig(
  project: PersistedProjectRecord,
  projectRoot: string,
  paseoHome?: string,
  logger?: Pick<Logger, "warn">,
): Promise<PaseoProjectConfig | undefined> {
  try {
    if (paseoHome) {
      const result = await readProjectConfigForProject({ paseoHome, project });
      if (!result.ok) {
        throw new Error(result.error.code);
      }
      return result.config === null ? undefined : PaseoConfigSchema.parse(result.config).project;
    }
    const legacyJson = await readPaseoConfigJson(projectRoot);
    return legacyJson === null ? undefined : PaseoConfigSchema.parse(legacyJson).project;
  } catch (error) {
    logger?.warn(
      { err: error, projectId: project.projectId, projectRoot },
      "Failed to load project context from paseo.json",
    );
    return undefined;
  }
}

async function readPluginProjectPrompt(
  reader: ((projectId: string) => string | null | Promise<string | null>) | undefined,
  projectId: string,
): Promise<string> {
  return (await reader?.(projectId)) ?? "";
}

export async function loadProjectAgentContext(input: {
  workspaceId: string;
  projectRegistry: Pick<ProjectRegistry, "get">;
  workspaceRegistry: Pick<WorkspaceRegistry, "get">;
  paseoHome?: string;
  cloudDocumentCacheService?: CloudDocumentCacheService;
  readPluginProjectContext?: (projectId: string) => string | null | Promise<string | null>;
  readSubstituteProjectContext?: (projectId: string) => string | null | Promise<string | null>;
  logger?: Pick<Logger, "warn">;
}): Promise<ProjectAgentContext | null> {
  const workspace = await input.workspaceRegistry.get(input.workspaceId);
  if (!workspace) return null;
  const project = await input.projectRegistry.get(workspace.projectId);
  if (!project) return null;

  const projectRoot = input.paseoHome
    ? resolveProjectStoragePath({ paseoHome: input.paseoHome, project })
    : (project.rootPath ?? workspace.cwd);
  const projectDirectory = project.rootPath ? path.resolve(project.rootPath) : projectRoot;
  if (input.paseoHome) {
    await ensureManagedProjectStorageRoot(input.paseoHome, project.projectId);
  }
  let projectConfig = await readProjectConfig(project, projectRoot, input.paseoHome, input.logger);
  if (input.paseoHome) {
    await syncProjectGitResources({
      projectRoot,
      projectConfig,
      logger: input.logger,
    });
    await reconcileManagedProjectRepositories({
      paseoHome: input.paseoHome,
      project,
      logger: input.logger,
    });
    projectConfig = await readProjectConfig(project, projectRoot, input.paseoHome, input.logger);
  }
  const variables = {
    ...projectConfig?.variables,
    projectId: project.projectId,
    projectName: project.customName ?? project.displayName,
    projectRoot,
    projectDirectory,
    workspaceId: workspace.workspaceId,
    workspaceName: workspace.title ?? workspace.displayName,
    workspaceDirectory: workspace.cwd,
  };
  const directories = await resolveProjectDirectories({
    projectId: project.projectId,
    projectRoot,
    projectDirectory,
    workspaceId: workspace.workspaceId,
    workspaceDirectory: workspace.cwd,
    projectConfig,
    paseoHome: input.paseoHome,
    variables,
  });
  const inheritedKnowledge = await loadParentProjectKnowledge({
    project,
    projectRegistry: input.projectRegistry,
    resolveLayer: async (ancestor) => {
      const ancestorRoot = input.paseoHome
        ? resolveProjectStoragePath({ paseoHome: input.paseoHome, project: ancestor })
        : (ancestor.rootPath ?? workspace.cwd);
      const ancestorDirectory = ancestor.rootPath ? path.resolve(ancestor.rootPath) : ancestorRoot;
      const ancestorConfig = await readProjectConfig(
        ancestor,
        ancestorRoot,
        input.paseoHome,
        input.logger,
      );
      if (input.paseoHome) {
        await syncProjectGitResources({
          projectRoot: ancestorRoot,
          projectConfig: ancestorConfig,
          logger: input.logger,
          includeProjectDirectories: false,
        });
      }
      const ancestorVariables = {
        ...ancestorConfig?.variables,
        projectId: ancestor.projectId,
        projectName: ancestor.customName ?? ancestor.displayName,
        projectRoot: ancestorRoot,
        projectDirectory: ancestorDirectory,
        workspaceId: workspace.workspaceId,
        workspaceName: workspace.title ?? workspace.displayName,
        workspaceDirectory: workspace.cwd,
      };
      const ancestorDirectories = await resolveProjectDirectories({
        projectId: ancestor.projectId,
        projectRoot: ancestorRoot,
        projectDirectory: ancestorDirectory,
        workspaceId: workspace.workspaceId,
        workspaceDirectory: workspace.cwd,
        projectConfig: ancestorConfig,
        paseoHome: input.paseoHome,
        variables: ancestorVariables,
      });
      const ancestorCloudKnowledge = await resolveProjectKnowledgeWithCloudCache({
        projectConfig: ancestorConfig,
        projectId: ancestor.projectId,
        paseoHome: input.paseoHome,
        service: input.cloudDocumentCacheService,
        logger: input.logger,
        resolveLocalPath: (source) =>
          resolveProjectPath(ancestorDirectory, replaceVariables(source.trim(), ancestorVariables)),
      });
      return {
        knowledgeDirectories: ancestorDirectories.knowledge,
        knowledge: ancestorCloudKnowledge.knowledge,
        authIssues: ancestorCloudKnowledge.authIssues,
      };
    },
  });
  directories.knowledge = Array.from(
    new Set([...inheritedKnowledge.knowledgeDirectories, ...directories.knowledge]),
  );
  const cloudKnowledge = await resolveProjectKnowledgeWithCloudCache({
    projectConfig,
    projectId: project.projectId,
    paseoHome: input.paseoHome,
    service: input.cloudDocumentCacheService,
    logger: input.logger,
    resolveLocalPath: (source) =>
      resolveProjectPath(projectDirectory, replaceVariables(source.trim(), variables)),
  });
  const knowledge = mergeProjectKnowledge([
    ...inheritedKnowledge.knowledgeLayers,
    cloudKnowledge.knowledge,
  ]);
  const larkContextPrompt = input.paseoHome
    ? buildProjectLarkContextPrompt(
        await readProjectLarkContextSnapshots(input.paseoHome, project.projectId),
      )
    : "";
  const pluginProjectPrompt = await readPluginProjectPrompt(
    input.readPluginProjectContext,
    project.projectId,
  );
  const substituteProjectPrompt = await readPluginProjectPrompt(
    input.readSubstituteProjectContext,
    project.projectId,
  );
  const managedWorkspacePath = input.paseoHome
    ? resolveManagedWorkspacePath(input.paseoHome, project.projectId, workspace.workspaceId)
    : null;
  if (
    input.paseoHome &&
    managedWorkspacePath &&
    directories.workspaceData.includes(managedWorkspacePath)
  ) {
    await ensureManagedWorkspacePath(input.paseoHome, project.projectId, workspace.workspaceId);
  }
  for (const directory of directories.workspaceData) {
    try {
      await mkdir(directory, { recursive: true });
    } catch (error) {
      input.logger?.warn(
        { err: error, directory, workspaceId: workspace.workspaceId },
        "Failed to create project workspace data directory",
      );
    }
  }
  return {
    project,
    workspace,
    directories,
    knowledge,
    variables,
    authIssues: [...inheritedKnowledge.authIssues, ...cloudKnowledge.authIssues],
    prompt: buildProjectContextPrompt({
      projectId: project.projectId,
      projectName: project.customName ?? project.displayName,
      projectRoot,
      workspaceId: workspace.workspaceId,
      workspaceDirectory: workspace.cwd,
      directories,
      knowledge,
      pluginProjectPrompt,
      substituteProjectPrompt,
      larkContextPrompt,
    }),
  };
}

export async function withProjectAgentContext(input: {
  config: AgentSessionConfig;
  workspaceId: string;
  projectRegistry: Pick<ProjectRegistry, "get">;
  workspaceRegistry: Pick<WorkspaceRegistry, "get">;
  paseoHome?: string;
  cloudDocumentCacheService?: CloudDocumentCacheService;
  readPluginProjectContext?: (projectId: string) => string | null | Promise<string | null>;
  readSubstituteProjectContext?: (projectId: string) => string | null | Promise<string | null>;
  onAuthIssues?: (issues: readonly CloudDocumentAuthenticationIssue[]) => void;
  logger?: Pick<Logger, "warn">;
}): Promise<ProjectAwareAgentSessionConfig> {
  const context = await loadProjectAgentContext(input);
  if (!context) return input.config;
  input.onAuthIssues?.(context.authIssues);
  const writableProjectDirectories = normalizeWritableProjectDirectories(
    context.directories.project,
  );
  return {
    ...input.config,
    writableProjectDirectories,
    systemPrompt: composeSystemPromptParts(input.config.systemPrompt, context.prompt),
  };
}
