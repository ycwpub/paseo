/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- Dynamic field rows bind their current draft and accessibility state; they are not memoized consumers. */
/* oxlint-disable complexity -- Rendering branches correspond directly to validated card and field kinds. */
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { PressHighlight as Pressable } from "../components/ui/press-highlight";
import { FormTextInput as TextInput } from "../components/ui/form-field";
import type { ExperienceApi, ExperienceCard } from "../../../protocol/src/personal-experience";
import { type CardDraft, CardDraftStore } from "./drafts";
import { HtmlPreview } from "./HtmlPreview";

export function ExperienceCardView({
  card,
  api,
  drafts,
  onSaved,
}: {
  card: ExperienceCard;
  api: ExperienceApi;
  drafts: CardDraftStore;
  onSaved(): void;
}) {
  const [draft, setDraft] = useState<CardDraft>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const writes = useRef(Promise.resolve());
  const edits = useRef(0);
  useEffect(() => {
    let active = true;
    const epoch = edits.current;
    writes.current
      .then(() => drafts.load(card))
      .then((value) => {
        if (active && epoch === edits.current) setDraft(value);
        return undefined;
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [card, drafts]);
  async function edit(id: string, value: string | boolean) {
    if (!draft || busy) return;
    edits.current++;
    const values = { ...draft.values, [id]: value };
    setDraft({ ...draft, values });
    setError("");
    const write = writes.current.catch(() => undefined).then(() => drafts.setValues(card, values));
    writes.current = write;
    try {
      await write;
    } catch (e) {
      setError(String(e));
    }
  }
  async function submit() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await writes.current;
      await drafts.submit(card, api);
      setDraft(await drafts.load(card));
      onSaved();
    } catch (e) {
      setDraft(await drafts.load(card).catch(() => undefined));
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const receipt = card.submission ?? draft?.receipt;
  const locked = busy || !draft || !!receipt || !!draft.pending;
  return (
    <View
      style={{
        borderColor: "#c8d0dc",
        borderWidth: 1,
        borderRadius: 14,
        backgroundColor: "#ffffff",
        padding: 18,
        gap: 12,
      }}
    >
      <Text style={{ color: "#263247", fontSize: 18, fontWeight: "600" }}>{card.title}</Text>
      <Text style={{ color: "#526078" }}>
        {card.kind} card - revision {card.revision}
      </Text>
      {card.kind === "form" &&
        card.fields?.map((field) => (
          <View key={field.id} style={{ gap: 8 }}>
            <Text style={{ color: "#263247" }}>
              {field.label}
              {field.required ? " (required)" : ""}
            </Text>
            {field.kind === "text" && (
              <TextInput
                accessibilityLabel={field.label}
                editable={!locked}
                value={String(draft?.values[field.id] ?? "")}
                onChangeText={(value) => {
                  void edit(field.id, value);
                }}
                style={{ borderColor: "#9aa7ba", borderWidth: 1, padding: 10, color: "#263247" }}
              />
            )}
            {field.kind === "choice" &&
              field.options?.map((option) => (
                <Pressable
                  key={option}
                  accessibilityRole="button"
                  accessibilityLabel={`${field.label}: ${option}`}
                  accessibilityState={{
                    disabled: locked,
                    selected: draft?.values[field.id] === option,
                  }}
                  disabled={locked}
                  onPress={() => {
                    void edit(field.id, option);
                  }}
                  style={{
                    padding: 10,
                    borderRadius: 8,
                    backgroundColor: draft?.values[field.id] === option ? "#d4e5dd" : "#eef1f6",
                  }}
                >
                  <Text style={{ color: "#263247" }}>{option}</Text>
                </Pressable>
              ))}
            {field.kind === "toggle" && (
              <Pressable
                accessibilityRole="checkbox"
                accessibilityLabel={field.label}
                accessibilityState={{ checked: draft?.values[field.id] === true, disabled: locked }}
                disabled={locked}
                onPress={() => {
                  void edit(field.id, draft?.values[field.id] !== true);
                }}
              >
                <Text style={{ color: "#263247" }}>
                  {draft?.values[field.id] === true ? "Yes" : "No"}
                </Text>
              </Pressable>
            )}
          </View>
        ))}
      {card.kind === "live" && (
        <View accessibilityLiveRegion="polite">
          {Object.entries(card.values).map(([name, value]) => (
            <Text key={name} style={{ color: "#263247" }}>
              {name}: {String(value)}
            </Text>
          ))}
        </View>
      )}
      {card.kind === "html" && (
        <>
          <Text style={{ color: "#526078" }}>
            Requested tier: {card.htmlTier ?? "static"}. Static preview only; scripts and actions
            are disabled.
          </Text>
          <HtmlPreview title={card.title} html={card.html ?? ""} />
        </>
      )}
      {card.kind === "form" &&
        (receipt ? (
          <Text style={{ color: "#285e47" }}>Saved locally. No message was sent.</Text>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={draft?.pending ? "Retry same submission" : "Save card locally"}
            accessibilityState={{ disabled: busy || !draft }}
            disabled={busy || !draft}
            onPress={() => {
              void submit();
            }}
            style={{ padding: 12, borderRadius: 8, backgroundColor: "#d4e5dd" }}
          >
            <Text style={{ color: "#263247" }}>
              {draft?.pending ? "Retry same submission" : "Save card locally"}
            </Text>
          </Pressable>
        ))}
      {!!error && (
        <Text accessibilityRole="alert" style={{ color: "#a31919" }}>
          {error}
        </Text>
      )}
      {!!draft?.pending && /REVISION_CONFLICT|INVALID_VALUES/.test(error) && (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            setBusy(true);
            drafts
              .discard(card)
              .then(() => drafts.load(card))
              .then(setDraft)
              .catch((e) => setError(String(e)))
              .finally(() => setBusy(false));
          }}
          disabled={busy}
        >
          <Text style={{ color: "#263247" }}>Discard rejected draft and reload</Text>
        </Pressable>
      )}
    </View>
  );
}
