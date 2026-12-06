import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { router } from "expo-router";
import type { WorkspaceProjectDescriptorPayload } from "@getpaseo/protocol/messages";
import { pickDirectory } from "@/desktop/pick-directory";
import { getOpenProjectFailureReason, registerProjectDescriptor } from "@/hooks/open-project";
import { useCloneGithubProject, useOpenProject } from "@/hooks/use-open-project";
import { getHostRuntimeStore, useHostRuntimeClient } from "@/runtime/host-runtime";
import { useAddProjectFlowStore } from "@/stores/add-project-flow-store";
import type { AddProjectFlowRequest } from "@/stores/add-project-flow-store";
import { usePanelStore } from "@/stores/panel-store";
import { useSessionStore } from "@/stores/session-store";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";
import { getProjectDescriptorSourceDirectory } from "@/projects/host-project-model";
import {
  failAddProjectSubmission,
  startAddProjectSubmission,
  type AddProjectFlowState,
  type AddProjectLocalError,
  type GithubRepositoryChoice,
} from "./model";

/** A failure found before any work starts, shown the same way as one the host reports. */
function rejectSubmission(
  state: AddProjectFlowState,
  localError: AddProjectLocalError,
): AddProjectFlowState {
  return failAddProjectSubmission(
    startAddProjectSubmission(state),
    LOCAL_ERROR_MESSAGES[localError],
    localError,
  );
}

export interface AddProjectActions {
  openFolder: (path: string) => void;
  browse: () => void;
  clone: (repository: GithubRepositoryChoice, location: string) => void;
  /** Expects a name that passed `validateNewFolderName`; the New folder tab only offers those. */
  createFolder: (name: string, location: string) => void;
  createDirectorylessProject: (name: string) => void;
}

/** What a submission's work reports: the project to open, or why it failed. */
type SubmissionOutcome =
  | { ok: true; project: WorkspaceProjectDescriptorPayload }
  | { ok: false; error: string; localError?: AddProjectLocalError };

const LOCAL_ERROR_MESSAGES: Record<AddProjectLocalError, string> = {
  folderNotFound: "Folder not found",
  open: "Unable to add project",
  browse: "Unable to browse for a folder",
  clone: "Unable to clone project",
  createFolder: "Unable to create folder",
  createProject: "Unable to create project",
};

function localFailure(localError: AddProjectLocalError): SubmissionOutcome {
  return { ok: false, error: LOCAL_ERROR_MESSAGES[localError], localError };
}

/**
 * The three ways a project gets added. Each one records its progress and failure in the flow
 * state and, on success, closes the flow and opens a new workspace for the project.
 */
export function useAddProjectActions(input: {
  hostId: string | null;
  setState: Dispatch<SetStateAction<AddProjectFlowState>>;
  onClose: () => void;
  request: AddProjectFlowRequest;
}): AddProjectActions {
  const { hostId, setState, onClose, request } = input;
  const client = useHostRuntimeClient(hostId ?? "");
  const openProject = useOpenProject(hostId);
  const cloneGithubProject = useCloneGithubProject(hostId);
  const setHasHydratedWorkspaces = useSessionStore((store) => store.setHasHydratedWorkspaces);
  const rememberLocation = useAddProjectFlowStore((store) => store.rememberLocation);
  // The running submission, if any. It belongs to the open sheet and the host it started on:
  // closing the sheet or losing that host abandons it, so a late result neither navigates nor
  // blocks the next submission.
  const submissionRef = useRef<symbol | null>(null);
  useEffect(
    () => () => {
      submissionRef.current = null;
    },
    [hostId],
  );

  /** Runs one submission at a time and opens a new workspace for the project it adds. */
  const run = useCallback(
    async (
      serverId: string,
      work: () => Promise<SubmissionOutcome>,
      fallbackError: AddProjectLocalError,
      directoryless = false,
    ) => {
      if (submissionRef.current) return;
      const submission = Symbol("add-project-submission");
      submissionRef.current = submission;
      const isCurrent = () => submissionRef.current === submission;
      setState(startAddProjectSubmission);
      let outcome: SubmissionOutcome;
      try {
        outcome = await work();
      } catch (error) {
        outcome =
          error instanceof Error && error.message
            ? { ok: false, error: error.message }
            : localFailure(fallbackError);
      }
      if (!isCurrent()) return;
      submissionRef.current = null;
      if (!outcome.ok) {
        setState((state) => failAddProjectSubmission(state, outcome.error, outcome.localError));
        return;
      }
      onClose();
      if (directoryless) {
        request.onProjectCreated?.({ serverId, project: outcome.project });
        return;
      }
      usePanelStore.getState().showMobileAgent();
      router.push(
        buildNewWorkspaceRoute({
          serverId,
          projectId: outcome.project.projectId,
          sourceDirectory: getProjectDescriptorSourceDirectory(outcome.project),
          displayName: outcome.project.projectDisplayName,
        }),
      );
    },
    [onClose, request, setState],
  );

  const openFolder = useCallback(
    (path: string) => {
      if (!hostId) return;
      void run(
        hostId,
        async () => {
          const result = await openProject(path);
          if (result.ok) return { ok: true, project: result.project };
          if (getOpenProjectFailureReason(result) === "directory_not_found") {
            return localFailure("folderNotFound");
          }
          return result.error == null ? localFailure("open") : { ok: false, error: result.error };
        },
        "open",
      );
    },
    [hostId, openProject, run],
  );

  // The desktop folder dialog is modal to the window, so nothing else can start while it is open.
  const browse = useCallback(() => {
    if (!hostId || submissionRef.current) return;
    void (async () => {
      try {
        const path = await pickDirectory();
        if (path) openFolder(path);
      } catch {
        setState((state) => rejectSubmission(state, "browse"));
      }
    })();
  }, [hostId, openFolder, setState]);

  const clone = useCallback(
    (repository: GithubRepositoryChoice, location: string) => {
      if (!hostId) return;
      void run(
        hostId,
        async () => {
          const result = await cloneGithubProject(
            repository.cloneUrl,
            location,
            repository.cloneProtocol,
          );
          if (!result.ok) {
            return result.error == null
              ? localFailure("clone")
              : { ok: false, error: result.error };
          }
          rememberLocation(hostId, location);
          return { ok: true, project: result.project };
        },
        "clone",
      );
    },
    [cloneGithubProject, hostId, rememberLocation, run],
  );

  const createFolder = useCallback(
    (name: string, location: string) => {
      if (!hostId) return;
      void run(
        hostId,
        async () => {
          if (!client) return localFailure("createFolder");
          const payload = await client.createProjectDirectory({
            parentPath: location,
            name: name.trim(),
          });
          if (payload.error || !payload.project) {
            return payload.error == null
              ? localFailure("createFolder")
              : { ok: false, error: payload.error };
          }
          registerProjectDescriptor({
            serverId: hostId,
            project: payload.project,
            upsertProject: (serverId, project) =>
              getHostRuntimeStore().acceptProjectSnapshot(serverId, project),
            setHasHydratedWorkspaces,
          });
          rememberLocation(hostId, location);
          return { ok: true, project: payload.project };
        },
        "createFolder",
      );
    },
    [client, hostId, rememberLocation, run, setHasHydratedWorkspaces],
  );

  const createDirectorylessProject = useCallback(
    (name: string) => {
      if (!hostId || !name.trim()) return;
      void run(
        hostId,
        async () => {
          if (!client) return localFailure("createProject");
          const payload = await client.createDirectorylessProject({
            name: name.trim(),
            ...(request.parentProjectId ? { parentProjectId: request.parentProjectId } : {}),
          });
          if (payload.error || !payload.project) {
            return payload.error == null
              ? localFailure("createProject")
              : { ok: false, error: payload.error };
          }
          registerProjectDescriptor({
            serverId: hostId,
            project: payload.project,
            upsertProject: (serverId, project) =>
              getHostRuntimeStore().acceptProjectSnapshot(serverId, project),
            setHasHydratedWorkspaces,
          });
          return { ok: true, project: payload.project };
        },
        "createProject",
        true,
      );
    },
    [client, hostId, request.parentProjectId, run, setHasHydratedWorkspaces],
  );

  return { openFolder, browse, clone, createFolder, createDirectorylessProject };
}
