/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- Small controls bind the current avatar preference and non-memoized card collection. */
import { useEffect, useMemo, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { PressHighlight as Pressable } from "../components/ui/press-highlight";
import { FormTextInput as TextInput } from "../components/ui/form-field";
import type { ExperienceApi, ExperienceCard } from "../../../protocol/src/personal-experience";
import { ExperienceAvatar } from "./Avatar";
import type { AvatarPreference, AvatarState } from "./avatars";
import { ExperienceCardView } from "./Card";
import { CardDraftStore, type LocalStorage } from "./drafts";

export function PersonalExperienceChat({
  api,
  conversationId,
  storage,
  storageNamespace,
  theme = "light",
  avatarState = "idle",
}: {
  api: ExperienceApi;
  conversationId: string;
  storage: LocalStorage;
  storageNamespace: string;
  theme?: "light" | "dark";
  avatarState?: AvatarState;
}) {
  const [cards, setCards] = useState<ExperienceCard[]>([]);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [error, setError] = useState("");
  const [preference, setPreference] = useState<AvatarPreference>({
    pack: "orbit",
    tier: "regular",
    theme: "light",
  });
  const [preferenceReady, setPreferenceReady] = useState(false);
  const drafts = useMemo(
    () => new CardDraftStore(storage, storageNamespace),
    [storage, storageNamespace],
  );
  const info = api.info();
  useEffect(() => {
    let active = true;
    let running = false;
    setCards([]);
    const poll = async () => {
      if (running || !active) return;
      running = true;
      try {
        const next = await api.listCards(conversationId);
        if (active) {
          setCards(next);
          setError("");
        }
      } catch (e) {
        if (active) setError(String(e));
      } finally {
        running = false;
      }
    };
    void poll();
    const timer = setInterval(() => {
      void poll();
    }, 2000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [api, conversationId, refreshVersion]);
  const avatarKey = `persona-experience:${storageNamespace}:avatar`;
  useEffect(() => {
    let active = true;
    setPreferenceReady(false);
    storage
      .getItem(avatarKey)
      .then((raw) => {
        if (!active) return undefined;
        const saved: unknown = raw ? JSON.parse(raw) : undefined;
        if (
          saved &&
          typeof saved === "object" &&
          "pack" in saved &&
          "tier" in saved &&
          (saved.pack === "orbit" || saved.pack === "monogram") &&
          (saved.tier === "compact" || saved.tier === "regular" || saved.tier === "large")
        ) {
          const savedTheme = (saved as { theme?: unknown }).theme;
          setPreference({
            pack: saved.pack,
            tier: saved.tier,
            theme: savedTheme === "dark" || savedTheme === "light" ? savedTheme : theme,
          });
        }
        setPreferenceReady(true);
        return undefined;
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [storage, avatarKey, theme]);
  async function choose(next: AvatarPreference) {
    setPreferenceReady(false);
    try {
      await storage.setItem(avatarKey, JSON.stringify(next));
      setPreference(next);
    } catch (e) {
      setError(String(e));
    } finally {
      setPreferenceReady(true);
    }
  }
  const color = theme === "dark" ? "#e5ebf5" : "#263247";
  return (
    <View
      style={{
        flex: 1,
        padding: 20,
        gap: 16,
        backgroundColor: theme === "dark" ? "#182235" : "#f5f4f0",
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <ExperienceAvatar preference={preference} state={avatarState} />
        <View style={{ flex: 1 }}>
          <Text style={{ color, fontSize: 24, fontWeight: "600" }}>Personal assistant</Text>
          <Text style={{ color }}>{info.label}</Text>
        </View>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        {(["orbit", "monogram"] as const).map((pack) => (
          <Pressable
            key={pack}
            accessibilityRole="button"
            accessibilityState={{ selected: preference.pack === pack, disabled: !preferenceReady }}
            disabled={!preferenceReady}
            onPress={() => {
              void choose({ ...preference, pack });
            }}
          >
            <Text style={{ color }}>Pack: {pack}</Text>
          </Pressable>
        ))}
        {(["compact", "regular", "large"] as const).map((tier) => (
          <Pressable
            key={tier}
            accessibilityRole="button"
            disabled={!preferenceReady}
            onPress={() => {
              void choose({ ...preference, tier });
            }}
          >
            <Text style={{ color }}>Size: {tier}</Text>
          </Pressable>
        ))}
        {(["light", "dark"] as const).map((avatarTheme) => (
          <Pressable
            key={avatarTheme}
            accessibilityRole="button"
            accessibilityState={{ selected: preference.theme === avatarTheme }}
            disabled={!preferenceReady}
            onPress={() => {
              void choose({ ...preference, theme: avatarTheme });
            }}
          >
            <Text style={{ color }}>Avatar theme: {avatarTheme}</Text>
          </Pressable>
        ))}
      </View>
      <Text style={{ color }}>
        Cards stay in the main conversation. Saving a card records a local receipt, not a message.
      </Text>
      {!!error && (
        <Text accessibilityRole="alert" style={{ color: "#c94c4c" }}>
          {error}
        </Text>
      )}
      <ScrollView contentContainerStyle={{ gap: 16 }}>
        {cards.map((card) => (
          <ExperienceCardView
            key={card.id}
            card={card}
            api={api}
            drafts={drafts}
            onSaved={() => {
              setRefreshVersion((version) => version + 1);
            }}
          />
        ))}
      </ScrollView>
      <TextInput
        accessibilityLabel="Message composer unavailable"
        editable={false}
        placeholder="Sending is not connected"
        style={{ color, borderWidth: 1, borderColor: "#8b98ab", padding: 12 }}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Send unavailable"
        accessibilityState={{ disabled: true }}
        disabled
      >
        <Text style={{ color }}>Send unavailable</Text>
      </Pressable>
    </View>
  );
}
