import { expect, it } from "vitest";
import { answerCard } from "./lark-answer-card-format.js";

it("renders twelve links as markdown hyperlinks without an evaluation prompt or callback", () => {
  const actions = Array.from({ length: 12 }, (_, index) => ({
    id: `link${index}`,
    type: "link" as const,
    label: `链接${index}`,
    url: `https://example.com/${index}`,
  }));
  const card = answerCard({ nonce: "n", carrierId: "c", cardText: "**回答**", actions });
  const elements = (card.body as { elements: Array<{ tag: string; columns?: unknown[] }> })
    .elements;
  expect(elements.filter((e) => e.tag === "column_set")).toEqual([]);
  expect(JSON.stringify(card)).not.toContain("可以评价");
  expect(JSON.stringify(card)).not.toContain("paseo_answer");
  expect(JSON.stringify(card)).not.toContain("paseo_voice");
  expect(JSON.stringify(card)).toContain("[链接0](https://example.com/0)");
  expect(JSON.stringify(card)).toContain("[链接11](https://example.com/11)");
});

it("renders a voice action as a paseo_voice callback with its configured label", () => {
  const card = answerCard({
    nonce: "n",
    carrierId: "c",
    cardText: "**回答**",
    actions: [{ id: "v", type: "voice", operation: "generate", label: "朗读这段" }],
  });
  const json = JSON.stringify(card);
  expect(json).toContain("paseo_voice");
  expect(json).toContain("朗读这段");
  expect(json).toContain('"operation":"generate"');
});

it("renders a link as a markdown hyperlink", () => {
  const card = answerCard({
    nonce: "n",
    carrierId: "c",
    cardText: "**回答**",
    actions: [{ id: "docs", type: "link", label: "查看文档", url: "https://example.com/docs" }],
  });
  const json = JSON.stringify(card);
  expect(json).toContain("[查看文档](https://example.com/docs)");
  expect(json).not.toContain("open_url");
});
