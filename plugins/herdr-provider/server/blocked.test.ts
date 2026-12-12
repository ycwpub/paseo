import { expect, test } from "vitest";
import { blockedChoices } from "./blocked.js";

test("parses cursor-only native menus without treating introductory prose as options", () => {
  const choices = blockedChoices(
    "Introductory prose\n\n  Yes, trust this folder\n> No, exit\n\nEnter to confirm",
  );
  expect(choices.map((choice) => choice.action.label)).toEqual([
    "Yes, trust this folder",
    "No, exit",
  ]);
  expect(choices[0]).toMatchObject({
    navigation: ["up"],
    commit: ["enter"],
    action: { behavior: "allow" },
  });
  expect(choices[1]).toMatchObject({
    navigation: [],
    action: { behavior: "deny" },
  });
});

test("never guesses a selected item or a decision for an unknown screen", () => {
  expect(blockedChoices("1. Yes\n2. No")).toEqual([]);
  expect(blockedChoices("Authentication required. Open a browser.")).toEqual([]);
  expect(blockedChoices("Prose\n> No, exit")).toEqual([]);
});
