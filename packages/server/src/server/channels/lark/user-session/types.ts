export type LarkRegionName = "feishu" | "lark";
export interface LarkAvatarAccount {
  userId: string;
  name: string;
  avatarUrl?: string;
  email?: string;
}
export interface LarkUserCredentials {
  region: LarkRegionName;
  cookies: Record<string, string>;
  savedAt: number;
  deviceId: string;
  appKey: string;
  userId: string;
  csrfToken: string;
  webAppId: string;
}
// Names retained at the attributed AgentDock protocol boundary only.
export type LarkAvatarCredentials = LarkUserCredentials;
export interface LarkAvatarLoginSnapshot {
  state: "idle" | "starting" | "waiting" | "scanned" | "success" | "failed" | "expired";
}
