export interface ManagedExecutionToolConfig {
  /** Where the tool has been verified to run under Host network policy. */
  managedExecution?: "local" | "project" | "project_browser";
}

declare module "./types.js" {
  interface PaseoToolConfig extends ManagedExecutionToolConfig {}
}
