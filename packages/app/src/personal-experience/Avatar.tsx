/* oxlint-disable react-perf/jsx-no-new-object-as-prop -- Small non-memoized avatar primitives derive geometry from independent pack, tier and state. */
import { useEffect, useRef } from "react";
import { Animated, View, Text } from "react-native";
import { avatarAppearance, type AvatarPreference, type AvatarState } from "./avatars";

// Original vector-like packs; no downloaded Persona artwork or remote image requests.
export function ExperienceAvatar({
  preference,
  state,
}: {
  preference: AvatarPreference;
  state: AvatarState;
}) {
  const look = avatarAppearance({ ...preference, state });
  const pulse = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (!look.pulse || typeof requestAnimationFrame !== "function") {
      pulse.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1.45, duration: 700, useNativeDriver: false }),
        Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: false }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [look.pulse, pulse]);
  const rings = Array.from({ length: look.rings }, (_, index) => index + 1);
  return (
    <View
      accessibilityLabel={`${preference.pack} avatar, ${state}`}
      style={{
        width: look.size,
        height: look.size,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {rings.map((ring) => (
        <View
          key={ring}
          pointerEvents="none"
          style={{
            position: "absolute",
            width: look.size + ring * 6,
            height: look.size + ring * 6,
            borderRadius: (look.size + ring * 6) / 2,
            borderWidth: 1,
            borderColor: look.border,
            opacity: 0.25,
          }}
        />
      ))}
      <View
        style={{
          width: look.size,
          height: look.size,
          backgroundColor: look.background,
          borderRadius: look.size / 2,
          borderWidth: 2,
          borderColor: look.border,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {look.pack === "monogram" ? (
          <Text style={{ color: "#263247", fontWeight: "700", fontSize: look.size * 0.4 }}>P</Text>
        ) : (
          <View
            style={{
              width: look.size * 0.6,
              height: look.size * 0.35,
              borderRadius: look.size / 2,
              borderWidth: 2,
              borderColor: "#263247",
              transform: [{ rotate: "-25deg" }],
            }}
          >
            <View
              style={{
                width: look.size * 0.16,
                height: look.size * 0.16,
                borderRadius: look.size,
                backgroundColor: "#263247",
                alignSelf: "center",
              }}
            />
          </View>
        )}
        <Animated.View
          style={{
            position: "absolute",
            right: -1,
            bottom: -1,
            width: Math.max(10, look.size / 5),
            height: Math.max(10, look.size / 5),
            borderRadius: look.size,
            backgroundColor: look.stateColor,
            borderWidth: 2,
            borderColor: look.border,
            transform: [{ scale: pulse }],
          }}
        />
      </View>
    </View>
  );
}
