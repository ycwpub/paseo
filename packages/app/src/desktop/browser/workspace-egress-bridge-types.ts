export interface WorkspaceEgressBrowserBridge {
  prepareEgress?: (input: {
    browserId: string;
    workspaceId: string;
    serverId: string;
  }) => Promise<string>;
}

declare module "../host" {
  interface DesktopBrowserBridge extends WorkspaceEgressBrowserBridge {}
}
