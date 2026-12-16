import type { LarkAnswerCardAction } from "@getpaseo/protocol/channel/lark/answer-card-actions";
import type { LarkAnswerRating } from "./lark-answer-evaluation-service.js";
import { formatLarkAnswerCardText } from "./lark-answer-card.js";

export interface LarkAnswerCardFormatEntry {
  nonce: string;
  carrierId: string;
  cardText: string;
  actions: LarkAnswerCardAction[];
  voiceStatus?: string;
}

function isRating(value: unknown): value is LarkAnswerRating {
  return value === "positive" || value === "progress" || value === "negative";
}

function buttonType(rating: LarkAnswerRating): string {
  if (rating === "positive") return "primary";
  if (rating === "negative") return "danger";
  return "default";
}

function button(
  entry: LarkAnswerCardFormatEntry,
  label: string,
  rating: LarkAnswerRating,
  submit = false,
): unknown {
  return {
    tag: "button",
    text: { tag: "plain_text", content: label },
    type: buttonType(rating),
    ...(submit ? { name: "submit", form_action_type: "submit" } : {}),
    behaviors: [
      {
        type: "callback",
        value: {
          kind: "paseo_answer",
          nonce: entry.nonce,
          carrierId: entry.carrierId,
          rating,
          operation: submit ? "submit" : "rate",
        },
      },
    ],
  };
}

function voiceButton(
  entry: LarkAnswerCardFormatEntry,
  operation: "generate" | "query" | "cancel" = "generate",
): unknown {
  const labels = { generate: "生成朗读摘要", query: "查询语音状态", cancel: "取消语音任务" };
  return {
    tag: "button",
    text: { tag: "plain_text", content: labels[operation] },
    type: "default",
    behaviors: [
      {
        type: "callback",
        value: { kind: "paseo_voice", nonce: entry.nonce, carrierId: entry.carrierId, operation },
      },
    ],
  };
}

export function answerCard(
  entry: LarkAnswerCardFormatEntry,
  state: "initial" | "form" | LarkAnswerRating = "initial",
): Record<string, unknown> {
  const submitted = isRating(state);
  const ratingAction = entry.actions.find(
    (action) => action.type === "rating" && action.rating === state,
  );
  const hasRatings = entry.actions.some((action) => action.type === "rating");
  const elements: unknown[] = [
    {
      tag: "markdown",
      content: formatLarkAnswerCardText(entry.cardText),
    },
    ...(hasRatings
      ? [
          {
            tag: "markdown",
            content: submitted
              ? `已选择：${ratingAction?.label ?? state}，感谢你的反馈。`
              : "这个回答对你有帮助吗？只有发起人可以评价；卡片发送后 10 分钟内有效。",
          },
        ]
      : []),
  ];
  const actions = submitted
    ? entry.actions.filter((action) => action.type === "link")
    : entry.actions;
  for (let index = 0; index < actions.length; index += 3) {
    elements.push({
      tag: "column_set",
      columns: actions.slice(index, index + 3).map((action) => ({
        tag: "column",
        width: "weighted",
        weight: 1,
        elements: [
          action.type === "rating"
            ? button(entry, action.label, action.rating)
            : {
                tag: "button",
                text: { tag: "plain_text", content: action.label },
                type: "default",
                behaviors: [{ type: "open_url", default_url: action.url }],
              },
        ],
      })),
    });
  }
  if (state === "form")
    elements.push({
      tag: "form",
      name: "answer_evaluation_form",
      elements: [
        {
          tag: "input",
          name: "reason",
          width: "fill",
          placeholder: { tag: "plain_text", content: "原因（可选）" },
        },
        {
          tag: "input",
          name: "comment",
          input_type: "multiline_text",
          rows: 3,
          auto_resize: true,
          max_rows: 8,
          width: "fill",
          placeholder: { tag: "plain_text", content: "补充说明（可选）" },
        },
        button(
          entry,
          `提交${entry.actions.find((action) => action.type === "rating" && action.rating === "negative")?.label ?? "差评"}`,
          "negative",
          true,
        ),
      ],
    });
  elements.push(voiceButton(entry), voiceButton(entry, "query"), voiceButton(entry, "cancel"));
  if (entry.voiceStatus)
    elements.push({
      tag: "div",
      text: { tag: "plain_text", content: entry.voiceStatus },
    });
  return {
    schema: "2.0",
    header: {
      title: { tag: "plain_text", content: submitted ? "回答 · 已评价" : "回答" },
      template: "blue",
    },
    body: { elements },
  };
}
