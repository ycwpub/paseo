import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  configureNativeHost,
  NativeHostSettingsSchema,
  NATIVE_HOST_SETTINGS_KEY,
  defaultNativeHostSettings,
  type NativeHostSettings,
} from "../native-persona/native-host-config.native";
export type LocalHostSettings = NativeHostSettings;
export const localHostSupported = true;
export async function readLocalHostSettings(): Promise<NativeHostSettings> {
  const value = await AsyncStorage.getItem(NATIVE_HOST_SETTINGS_KEY);
  return value ? NativeHostSettingsSchema.parse(JSON.parse(value)) : defaultNativeHostSettings;
}
export const saveLocalHostSettings = configureNativeHost;
