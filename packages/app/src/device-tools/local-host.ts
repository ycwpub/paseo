export interface LocalHostSettings {
  enabled: boolean;
  serverId: string | null;
  healthOptIn: boolean;
  name: string;
}
export const localHostSupported = false;
export async function readLocalHostSettings(): Promise<LocalHostSettings | null> {
  return null;
}
export async function saveLocalHostSettings(_settings: LocalHostSettings): Promise<void> {
  throw new Error("Local native host settings require a native application");
}
