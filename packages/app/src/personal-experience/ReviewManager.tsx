/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- Snapshot and comment rows bind selected immutable IDs and current owner actions. */
import { useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { PressHighlight as Pressable } from "../components/ui/press-highlight";
import { FormTextInput as TextInput } from "../components/ui/form-field";
import type {
  ExperienceApi,
  ExperienceCard,
  OwnerReview,
  ReviewComment,
  ReviewSnapshot,
} from "../../../protocol/src/personal-experience";

export function ReviewManager({
  api,
  cards,
  reviewOrigin,
}: {
  api: ExperienceApi;
  cards: ExperienceCard[];
  reviewOrigin: string;
}) {
  const [reviews, setReviews] = useState<ReviewSnapshot[]>([]);
  const [review, setReview] = useState<OwnerReview>();
  const [selected, setSelected] = useState<string[]>([]);
  const [title, setTitle] = useState("Shared review");
  const [label, setLabel] = useState("Reviewer");
  const [password, setPassword] = useState("");
  const [permission, setPermission] = useState<"read" | "comment">("read");
  const [ttl, setTtl] = useState("86400");
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const demo = api.info().mode === "demo";
  useEffect(() => {
    let active = true;
    if (!demo)
      api
        .listReviews()
        .then((value) => {
          if (active) setReviews(value);
          return undefined;
        })
        .catch((e) => {
          if (active) setError(String(e));
        });
    return () => {
      active = false;
    };
  }, [api, demo]);
  async function action(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await task();
      setReviews(await api.listReviews());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function expiresAt() {
    const seconds = Number(ttl);
    if (!Number.isSafeInteger(seconds) || seconds < 60 || seconds > 30 * 86400)
      throw Error("Expiry must be 60 to 2592000 seconds");
    return Date.now() + seconds * 1000;
  }
  if (demo) return <Text>External sharing is disabled in DEMO. No invite can be created.</Text>;
  return (
    <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }}>
      <Text style={{ fontSize: 24 }}>External reviews</Text>
      <Text>
        Only selected cards are copied. The portal cannot access live conversations. Invite links
        are secrets; share passwords separately.
      </Text>
      <TextInput accessibilityLabel="Snapshot title" value={title} onChangeText={setTitle} />
      <TextInput
        accessibilityLabel="Expiry in seconds"
        value={ttl}
        onChangeText={setTtl}
        keyboardType="number-pad"
      />
      {cards.map((card) => (
        <Pressable
          key={card.id}
          accessibilityRole="checkbox"
          accessibilityLabel={`Share ${card.title}`}
          accessibilityState={{ checked: selected.includes(card.id), disabled: busy }}
          disabled={busy}
          onPress={() =>
            setSelected((previous) =>
              previous.includes(card.id)
                ? previous.filter((id) => id !== card.id)
                : [...previous, card.id],
            )
          }
        >
          <Text>
            {selected.includes(card.id) ? "Selected: " : "Select: "}
            {card.title}
          </Text>
        </Pressable>
      ))}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Create snapshot"
        disabled={busy || !selected.length}
        onPress={() => {
          void action(async () => {
            const snapshot = await api.createReview({
              title,
              cardIds: selected,
              expiresAt: expiresAt(),
            });
            setReview(await api.getReview(snapshot.id));
            setLink("");
          });
        }}
      >
        <Text>Create snapshot</Text>
      </Pressable>
      {reviews.map((snapshot) => (
        <Pressable
          key={snapshot.id}
          accessibilityRole="button"
          disabled={busy}
          onPress={() => {
            void action(async () => {
              setReview(await api.getReview(snapshot.id));
              setLink("");
            });
          }}
        >
          <Text>
            {snapshot.title} -{" "}
            {snapshot.revoked ? "revoked" : new Date(snapshot.expiresAt).toLocaleString()}
          </Text>
        </Pressable>
      ))}
      {review && (
        <View style={{ gap: 12 }}>
          <Text style={{ fontSize: 20 }}>{review.title}</Text>
          <Text>{review.sections.length} immutable sections</Text>
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={() => {
              void action(async () => {
                setReview(await api.getReview(review.id));
              });
            }}
          >
            <Text>Refresh comments</Text>
          </Pressable>
          <TextInput accessibilityLabel="Reviewer label" value={label} onChangeText={setLabel} />
          <TextInput
            accessibilityLabel="Invite password (optional, minimum 8 characters)"
            secureTextEntry
            value={password}
            onChangeText={setPassword}
          />
          {(["read", "comment"] as const).map((value) => (
            <Pressable
              key={value}
              accessibilityRole="radio"
              accessibilityState={{ checked: permission === value }}
              onPress={() => setPermission(value)}
            >
              <Text>Permission: {value}</Text>
            </Pressable>
          ))}
          <Pressable
            accessibilityRole="button"
            disabled={busy || review.revoked || review.expiresAt <= Date.now()}
            onPress={() => {
              void action(async () => {
                const origin = new URL(reviewOrigin);
                if (
                  origin.protocol !== "https:" ||
                  origin.username ||
                  origin.password ||
                  origin.pathname !== "/" ||
                  origin.search ||
                  origin.hash
                )
                  throw Error("Review portal requires a canonical HTTPS origin");
                const invite = await api.createInvite({
                  reviewId: review.id,
                  label,
                  permission,
                  password: password || undefined,
                  expiresAt: Math.min(expiresAt(), review.expiresAt),
                });
                const url = new URL("/persona-review", origin);
                url.hash = new URLSearchParams({ token: invite.token }).toString();
                setLink(url.toString());
                setPassword("");
                setReview(await api.getReview(review.id));
              });
            }}
          >
            <Text>Create invite</Text>
          </Pressable>
          {!!link && (
            <View>
              <Text selectable>{link}</Text>
              <Pressable accessibilityRole="button" onPress={() => setLink("")}>
                <Text>Hide secret link</Text>
              </Pressable>
            </View>
          )}
          {review.invites.map((invite) => (
            <View key={invite.id}>
              <Text>
                {invite.label} - {invite.permission} -{" "}
                {invite.revoked ? "revoked" : new Date(invite.expiresAt).toLocaleString()} -{" "}
                {invite.passwordProtected ? "password protected" : "no password"}
              </Text>
              <Pressable
                accessibilityRole="button"
                disabled={busy || invite.revoked}
                onPress={() => {
                  void action(async () => {
                    await api.revokeInvite({ reviewId: review.id, inviteId: invite.id });
                    setLink("");
                    setReview(await api.getReview(review.id));
                  });
                }}
              >
                <Text>Revoke {invite.label}</Text>
              </Pressable>
            </View>
          ))}
          {review.comments.map((comment) => (
            <View key={comment.id}>
              <Text>
                {comment.author}: {comment.body} - {comment.status}
              </Text>
              {(["open", "in_progress", "resolved", "wontfix"] as ReviewComment["status"][]).map(
                (status) => (
                  <Pressable
                    key={status}
                    accessibilityRole="button"
                    disabled={busy || review.revoked}
                    onPress={() => {
                      void action(async () => {
                        await api.resolveComment({
                          reviewId: review.id,
                          commentId: comment.id,
                          expectedRevision: comment.revision,
                          status,
                        });
                        setReview(await api.getReview(review.id));
                      });
                    }}
                  >
                    <Text>Mark {status}</Text>
                  </Pressable>
                ),
              )}
            </View>
          ))}
          <Pressable
            accessibilityRole="button"
            disabled={busy || review.revoked}
            onPress={() => {
              void action(async () => {
                await api.revokeReview(review.id);
                setLink("");
                setReview(await api.getReview(review.id));
              });
            }}
          >
            <Text>Revoke entire snapshot</Text>
          </Pressable>
        </View>
      )}
      {!!error && (
        <Text accessibilityRole="alert" style={{ color: "#a31919" }}>
          {error}
        </Text>
      )}
    </ScrollView>
  );
}
