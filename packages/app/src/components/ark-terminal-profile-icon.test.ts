import { expect, it } from "vitest";
import { getTerminalProfileIcon } from "./ark-terminal-profile-icon";

it.each(["codex", "claude", "traecli", "opencode"])(
  "recognizes the %s icon on previously saved Node-wrapped Ark terminals",
  (agent) => {
    const owner = "ark-6e21f0b6-8b45-4180-a882-039aa769254a";
    for (const suffix of ["terminal", "model-with-codex-and-claude-terminal"]) {
      const profile = {
        id: `${owner}-${agent}-${suffix}`,
        name: "Renamed terminal",
        command: "/usr/local/bin/node",
        arkConnectionId: owner,
      };
      expect(getTerminalProfileIcon(profile)).toBe(agent);
      expect(getTerminalProfileIcon({ ...profile, icon: "pi" })).toBe("pi");
      expect(profile).not.toHaveProperty("icon");
    }
  },
);

it("does not infer an Ark icon from an unowned, mismatched or unknown terminal", () => {
  const profile = { id: "ark-team-codex-terminal", name: "Codex · ark", command: "node" };
  expect(getTerminalProfileIcon(profile)).toBeUndefined();
  expect(getTerminalProfileIcon({ ...profile, arkConnectionId: "ark-other" })).toBeUndefined();
  expect(
    getTerminalProfileIcon({
      ...profile,
      id: "ark-team-unknown-terminal",
      arkConnectionId: "ark-team",
    }),
  ).toBeUndefined();
  expect(getTerminalProfileIcon({ ...profile, command: "claude" })).toBe("claude");
});
