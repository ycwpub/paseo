const MAX_RELAY_CHAT_NAME_LENGTH = 100;
const RELAY_CHAT_NAME_PREFIX = "替身-";

export function buildLarkSubstituteRelayChatName(
  substituteName: string | null,
  peerName: string,
): string {
  const names: [string, string] = [
    substituteName?.trim() || "替身用户",
    peerName.trim() || "私聊用户",
  ];
  names.sort();
  const first = Array.from(names[0]);
  const second = Array.from(names[1]);
  const available = MAX_RELAY_CHAT_NAME_LENGTH - RELAY_CHAT_NAME_PREFIX.length - 1;
  const firstLimit = Math.min(
    first.length,
    Math.max(Math.floor(available / 2), available - second.length),
  );
  return `${RELAY_CHAT_NAME_PREFIX}${first.slice(0, firstLimit).join("")}-${second
    .slice(0, available - firstLimit)
    .join("")}`;
}
