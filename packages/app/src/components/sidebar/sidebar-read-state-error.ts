export function sidebarReadStateError(error: unknown, action: "read" | "unread"): string {
  return error instanceof Error ? error.message : `Failed to mark workspace as ${action}`;
}
