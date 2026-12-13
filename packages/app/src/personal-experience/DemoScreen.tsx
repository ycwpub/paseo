import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useState } from "react";
import { Text } from "react-native";
import type { ExperienceApi } from "../../../protocol/src/personal-experience";
import { createOfflineDemoApi } from "./demo";
import type { LocalStorage } from "./drafts";
import { PersonalExperienceChat } from "./MainChat";
export function IsolatedExperienceDemo({
  storage = AsyncStorage,
  theme = "light",
}: {
  storage?: LocalStorage;
  theme?: "light" | "dark";
}) {
  const [api, setApi] = useState<ExperienceApi>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setApi(undefined);
    createOfflineDemoApi(storage)
      .then((value) => {
        if (active) setApi(value);
        return undefined;
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [storage]);
  if (!api)
    return (
      <Text accessibilityRole={error ? "alert" : undefined}>
        {error || "Loading ISOLATED DEMO. No daemon or sending capability."}
      </Text>
    );
  return (
    <PersonalExperienceChat
      api={api}
      conversationId="demo-main"
      storage={storage}
      storageNamespace="isolated-demo"
      theme={theme}
    />
  );
}
