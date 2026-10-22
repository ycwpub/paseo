import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { View } from "react-native";
import { ShieldCheck } from "lucide-react-native";
import { StyleSheet } from "react-native-unistyles";
import { SettingsDetailNavigationHeader } from "@/screens/settings/settings-detail-navigation-header";
import type { SettingsDetailHeader } from "@/screens/settings/settings-feature-routes";

interface SecurityRequestPageNavigation {
  header: SettingsDetailHeader | null;
  setHeader: Dispatch<SetStateAction<SettingsDetailHeader | null>>;
}

const NavigationContext = createContext<SecurityRequestPageNavigation | null>(null);

export function SecurityRequestPageNavigationProvider({ children }: { children: ReactNode }) {
  const [header, setHeader] = useState<SettingsDetailHeader | null>(null);
  const value = useMemo(() => ({ header, setHeader }), [header]);
  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
}

export function useSecurityRequestPageNavigation(): SettingsDetailHeader | null {
  return useContext(NavigationContext)?.header ?? null;
}

export function SecurityRequestPageHeader({ title, onBack }: { title: string; onBack(): void }) {
  const navigation = useContext(NavigationContext);
  const setHeader = navigation?.setHeader;

  useEffect(() => {
    if (!setHeader) return;
    setHeader({ title, Icon: ShieldCheck, onBack });
    return () => setHeader(null);
  }, [onBack, setHeader, title]);

  if (navigation) return null;
  return (
    <View style={styles.standaloneHeader}>
      <SettingsDetailNavigationHeader
        title={title}
        Icon={ShieldCheck}
        iconColor={styles.iconColor.color}
        onBack={onBack}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  standaloneHeader: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: theme.spacing[4],
  },
  iconColor: {
    color: theme.colors.foregroundMuted,
  },
}));
