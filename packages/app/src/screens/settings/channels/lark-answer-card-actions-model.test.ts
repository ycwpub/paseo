import { expect, it } from "vitest";
import {
  answerCardActionErrors,
  addAnswerCardAction,
  moveAnswerCardAction,
  canSaveAnswerCardActions,
} from "./lark-answer-card-actions-model";
import { resolveLarkAnswerCardActions } from "@getpaseo/protocol/channel/lark/answer-card-actions";

it("adds links, voice actions and unused ratings, reorders immutably and validates row errors", () => {
  const defaults = resolveLarkAnswerCardActions();
  expect(defaults).toHaveLength(6);
  const actions = addAnswerCardAction(defaults, "link", "docs");
  expect(actions).toHaveLength(7);
  expect(answerCardActionErrors(actions)[6]).toContain("链接");
  expect(canSaveAnswerCardActions(true, actions)).toBe(false);
  expect(canSaveAnswerCardActions(false, actions)).toBe(true);
  expect(canSaveAnswerCardActions(true, [])).toBe(true);
  const moved = moveAnswerCardAction(actions, 6, -1);
  expect(moved[5]!.id).toBe("docs");
  expect(defaults[2]!.id).toBe("negative");
  expect(addAnswerCardAction(defaults, "rating", "new")).toEqual(defaults);
  expect(addAnswerCardAction(defaults, "voice", "voice-extra")).toEqual(defaults);
  expect(answerCardActionErrors([...defaults, { ...defaults[0]!, id: "copy" }])[6]).toContain(
    "评价",
  );
});
