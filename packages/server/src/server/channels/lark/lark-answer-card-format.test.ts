import { expect, it } from "vitest";
import { answerCard } from "./lark-answer-card-format.js";

it("renders twelve links in four rows without an evaluation prompt or callback", () => {
  const actions = Array.from({ length: 12 }, (_, index) => ({
    id: `link${index}`,
    type: "link" as const,
    label: `链接${index}`,
    url: `https://example.com/${index}`,
  }));
  const card = answerCard({ nonce: "n", carrierId: "c", cardText: "**回答**", actions });
  const elements = (card.body as { elements: Array<{ tag: string; columns?: unknown[] }> })
    .elements;
  expect(elements.filter((e) => e.tag === "column_set").map((e) => e.columns?.length)).toEqual([
    3, 3, 3, 3,
  ]);
  expect(JSON.stringify(card)).not.toContain("可以评价");
  expect(JSON.stringify(card)).not.toContain("paseo_answer");
  expect(JSON.stringify(card)).toContain("paseo_voice");
});
