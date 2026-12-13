import type { CommandCenterWorkspaceAgent } from "./results";
export type WorkspaceSearchMatch = CommandCenterWorkspaceAgent;

declare module "./results" {
  interface CommandCenterWorkspaceResult {
    /** First user input remains searchable without changing recency. */
    firstPrompt?: string;
    /** The host matched this agent's persisted content for the current query. */
    hostMatchedAgent?: CommandCenterWorkspaceAgent;
  }
}
