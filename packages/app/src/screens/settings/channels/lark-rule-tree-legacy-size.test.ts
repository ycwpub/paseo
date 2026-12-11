import { expect, test } from "vitest";
import {
  getLarkAudienceRuleTree,
  type LarkChannelBotStatus,
  type LarkRuleTree,
} from "@getpaseo/protocol/messages";
import {
  buildProcessorInput,
  formFromProcessor,
  validateProcessorForm,
} from "./lark-group-message-processor-form-model";
import {
  buildSubstituteModeInput,
  createSubstituteModeFormState,
} from "./lark-substitute-mode-form-model";

const groups = Array.from({ length: 26 }, (_, index) => ({
  id: `group-${index}`,
  conversationRules: [{ id: `chat-${index}`, type: "all_groups" as const }],
  userRules: [{ id: `user-${index}`, type: "all_users" as const }],
}));
const fields = {
  name: "Renamed",
  botId: "bot",
  provider: "codex",
  model: "gpt",
  cwd: "/repo",
  audienceAllowRuleGroups: groups,
  audienceAllowTree: undefined as LarkRuleTree | null | undefined,
};

test.each(["processor", "substitute"])(
  "preserves an untouched oversized legacy audience in %s saves",
  (kind) => {
    const form =
      kind === "processor"
        ? { ...formFromProcessor(null, []), ...fields }
        : { ...createSubstituteModeFormState(null, []), ...fields };
    const save = () =>
      kind === "processor"
        ? buildProcessorInput({
            form: form as ReturnType<typeof formFromProcessor>,
            ...validateProcessorForm(form as ReturnType<typeof formFromProcessor>, "existing"),
            cwd: "/repo",
            projectId: null,
          })
        : buildSubstituteModeInput({
            form: form as ReturnType<typeof createSubstituteModeFormState>,
            selectedBot: { id: "bot", appId: "app" } as LarkChannelBotStatus,
          });
    const saved = save();
    expect(saved.audienceAllowTree).toBeUndefined();
    expect(saved.audienceAllowRuleGroups).toEqual(groups);
    form.audienceAllowTree = getLarkAudienceRuleTree(fields, "allow");
    expect(save).toThrow(/128/u);
  },
);
