import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, expect, test } from "vitest";
import { LarkTaskMessageContent } from "@/screens/settings/channels/lark-task-message-content";

const messageEnd = "原始消息最后一行 END-OF-ORIGINAL-MESSAGE";
const cardRawMessage = {
  message_id: "om_card",
  message_type: "interactive",
  content: JSON.stringify({ elements: [{ tag: "button", value: { result_id: 123 } }] }),
  mentions: [{ id: { open_id: "ou_sender" } }],
};
const emptyRawMessage = { content: "{}" };
const deserializedCardBody = {
  elements: [
    { tag: "markdown", content: "数据监控报警" },
    {
      tag: "button",
      text: { tag: "plain_text", content: "确认报警" },
      value: { result_id: 123, action: "confirm" },
    },
  ],
};
const deserializedCardMessage = {
  ...cardRawMessage,
  content: JSON.stringify(deserializedCardBody),
};
const invalidContentMessage = { content: "  原始非 JSON 正文\n下一行  " };
const normalizedMessageText = [
  "  数据监控报警 {{message_text}}",
  "[确认报警]",
  ...Array.from({ length: 8 }, (_, index) => `归一化正文第 ${index + 1} 行`),
  "正文最后一行  ",
].join("\n");
const longMessage = [
  "  原始消息：保留开头空格",
  "第一行  两个空格\t制表符",
  "",
  ...Array.from({ length: 10 }, (_, index) => `消息第 ${index + 1} 段`),
  messageEnd,
  "  ",
].join("\n");

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const decodedPersonalBody = {
  text: "1+1",
  richText: {
    elements: {
      dictionary: {
        p: { tag: 1, property: { content: "1+1" } },
      },
    },
  },
};
const decodedPersonalMessage = {
  id: "7718419900011678662",
  type: 14,
  content: JSON.stringify(decodedPersonalBody),
};
test("displays preconverted personal content in both content and original message views", async () => {
  mountContent(
    <div data-testid="lark-preconverted-message-preview">
      <LarkTaskMessageContent content="1+1" rawMessage={decodedPersonalMessage} />
    </div>,
  );
  expect(messageText().textContent).toBe(JSON.stringify(decodedPersonalBody, null, 2));
  await page.getByRole("button", { name: "查看原始消息", exact: true }).click();
  const raw = page.getByTestId("lark-task-message-json").element();
  expect(JSON.parse(raw.textContent!).content).toBe(JSON.stringify(decodedPersonalBody));
  expect(page.getByTestId("lark-task-message-normalized-text").element().textContent).toBe("1+1");
  await page
    .getByTestId("lark-preconverted-message-preview")
    .screenshot({ path: "/private/tmp/paseo-lark-content-predecode-browser.png" });
});

function mountContent(children: React.ReactNode, width = 360) {
  container = document.createElement("div");
  container.style.width = `${width}px`;
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() => root?.render(children));
}

function messageText() {
  return page.getByTestId("lark-task-message-text").element();
}

function messageEndIsVisible() {
  const text = messageText();
  const node = text.firstChild;
  if (!node) throw new Error("Missing message text");
  const start = longMessage.indexOf(messageEnd);
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, start + messageEnd.length);
  const endBounds = range.getBoundingClientRect();
  const textBounds = text.getBoundingClientRect();
  return (
    endBounds.height > 0 &&
    endBounds.top >= textBounds.top &&
    endBounds.bottom <= textBounds.bottom &&
    endBounds.bottom <= window.innerHeight
  );
}

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  flushSync(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

test("expands the visible message end without truncation and collapses to three lines", async () => {
  await page.viewport(800, 900);
  mountContent(<LarkTaskMessageContent content={longMessage} />);
  expect(messageText().textContent).toBe(longMessage);
  expect(messageEndIsVisible()).toBe(false);
  expect(getComputedStyle(messageText()).webkitLineClamp).toBe("3");

  const expand = page.getByRole("button", { name: "展开消息内容", exact: true });
  await expect.element(expand).toBeVisible();
  await expect.element(expand).toHaveAttribute("aria-expanded", "false");
  await expand.click();

  const collapse = page.getByRole("button", { name: "收起消息内容", exact: true });
  await expect.element(collapse).toBeVisible();
  await expect.element(collapse).toHaveAttribute("aria-expanded", "true");
  expect(messageEndIsVisible()).toBe(true);
  expect(messageText().textContent).toBe(longMessage);
  expect(getComputedStyle(messageText()).webkitLineClamp).toBe("none");
  expect(getComputedStyle(messageText()).whiteSpace).toBe("pre-wrap");
  expect(getComputedStyle(messageText()).userSelect).toBe("text");
  window.getSelection()?.selectAllChildren(messageText());
  expect(window.getSelection()?.toString()).toBe(longMessage);

  await collapse.click();
  await expect.element(expand).toBeVisible();
  await expect.element(collapse).not.toBeInTheDocument();
  expect(messageEndIsVisible()).toBe(false);
  expect(getComputedStyle(messageText()).webkitLineClamp).toBe("3");
});

test("shows the empty-content placeholder without an expand control", async () => {
  mountContent(<LarkTaskMessageContent content="" />);
  await expect.element(page.getByText("（无消息内容）", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "查看原始消息", exact: true }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "收起原始消息", exact: true }))
    .not.toBeInTheDocument();
});

test("preserves whitespace-only original content rather than treating it as empty", async () => {
  const whitespace = "  \n\t\n  ";
  mountContent(<LarkTaskMessageContent content={whitespace} />);
  await page.getByRole("button", { name: "展开消息内容", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "收起消息内容", exact: true }))
    .toBeVisible();
  expect(messageText().textContent).toBe(whitespace);
  window.getSelection()?.selectAllChildren(messageText());
  expect(window.getSelection()?.toString()).toBe(whitespace);
});

test("wraps long unbroken original text within a narrow content column", async () => {
  await page.viewport(390, 900);
  const unbrokenMessage = `${"message".repeat(60)} END`;
  mountContent(<LarkTaskMessageContent content={unbrokenMessage} />, 240);
  await page.getByRole("button", { name: "展开消息内容", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "收起消息内容", exact: true }))
    .toBeVisible();
  expect(messageText().textContent).toBe(unbrokenMessage);
  expect(messageText().scrollWidth).toBeLessThanOrEqual(messageText().clientWidth);
  expect(messageText().scrollHeight).toBeLessThanOrEqual(messageText().clientHeight);
});

test("keeps expansion independent for multiple task messages", async () => {
  mountContent(
    <>
      <LarkTaskMessageContent content={longMessage} />
      <LarkTaskMessageContent content="另一条任务消息" />
    </>,
  );
  await page.getByRole("button", { name: "展开消息内容", exact: true }).nth(0).click();
  await expect
    .element(page.getByRole("button", { name: "收起消息内容", exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "展开消息内容", exact: true }))
    .toBeVisible();
  expect(
    getComputedStyle(page.getByTestId("lark-task-message-text").nth(1).element()).webkitLineClamp,
  ).toBe("3");
  await page.getByRole("button", { name: "展开消息内容", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "收起消息内容", exact: true }).nth(1))
    .toBeVisible();
  await page.getByRole("button", { name: "收起消息内容", exact: true }).nth(0).click();
  await expect
    .element(page.getByRole("button", { name: "收起消息内容", exact: true }))
    .toBeVisible();
  expect(
    getComputedStyle(page.getByTestId("lark-task-message-text").nth(1).element()).webkitLineClamp,
  ).toBe("none");
});

test("shows formatted original card JSON independently of the text preview", async () => {
  mountContent(<LarkTaskMessageContent content="卡片预览" rawMessage={cardRawMessage} />, 240);
  await page.getByRole("button", { name: "查看原始消息", exact: true }).click();
  const rawText = page.getByTestId("lark-task-message-json").element();
  expect(rawText.textContent).toBe(JSON.stringify(cardRawMessage, null, 2));
  expect(JSON.parse(rawText.textContent!)).toEqual(cardRawMessage);
  expect(rawText.scrollWidth).toBeLessThanOrEqual(rawText.clientWidth);
  window.getSelection()?.selectAllChildren(rawText);
  expect(window.getSelection()?.toString()).toBe(JSON.stringify(cardRawMessage, null, 2));
  expect(getComputedStyle(messageText()).webkitLineClamp).toBe("3");
  window.getSelection()?.removeAllRanges();
  await page.getByTestId("lark-task-message-json").screenshot({
    path: "/tmp/paseo-lark-raw-json-preview.png",
  });
  await page.getByRole("button", { name: "收起原始消息", exact: true }).click();
  await expect.element(page.getByTestId("lark-task-message-json")).not.toBeInTheDocument();
});

test("identifies missing legacy JSON and allows JSON without a text preview", async () => {
  mountContent(<LarkTaskMessageContent content="历史文本" />);
  await expect.element(page.getByText("原始消息 JSON 未留存", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "查看原始消息", exact: true }))
    .not.toBeInTheDocument();
  flushSync(() => root?.render(<LarkTaskMessageContent content="" rawMessage={emptyRawMessage} />));
  await page.getByRole("button", { name: "查看原始消息", exact: true }).click();
  expect(page.getByTestId("lark-task-message-json").element().textContent).toBe(
    '{\n  "content": "{}"\n}',
  );
});

test("shows deserialized card content with button values and keeps the complete message unchanged", async () => {
  await page.viewport(900, 1200);
  mountContent(
    <div data-testid="lark-content-json-preview">
      <LarkTaskMessageContent
        content="数据监控报警\n[确认报警]"
        rawMessage={deserializedCardMessage}
      />
    </div>,
    420,
  );
  expect(messageText().textContent).toBe(JSON.stringify(deserializedCardBody, null, 2));
  await page.getByRole("button", { name: "展开消息内容", exact: true }).click();
  window.getSelection()?.selectAllChildren(messageText());
  expect(JSON.parse(window.getSelection()!.toString())).toEqual(deserializedCardBody);
  window.getSelection()?.removeAllRanges();
  expect(messageText().scrollWidth).toBeLessThanOrEqual(messageText().clientWidth);

  await page.getByRole("button", { name: "查看原始消息", exact: true }).click();
  const original = page.getByTestId("lark-task-message-json").element();
  expect(JSON.parse(original.textContent!)).toEqual(deserializedCardMessage);
  expect(JSON.parse(original.textContent!).content).toBe(deserializedCardMessage.content);
  expect(getComputedStyle(messageText()).webkitLineClamp).toBe("none");
  await page.getByTestId("lark-content-json-preview").screenshot({
    path: "/tmp/paseo-lark-content-json-preview.png",
  });
  await page.getByRole("button", { name: "收起消息内容", exact: true }).click();
  expect(getComputedStyle(messageText()).webkitLineClamp).toBe("3");
  await expect.element(page.getByTestId("lark-task-message-json")).toBeVisible();
});

test("retains original content if parsing fails instead of showing normalized card text", async () => {
  mountContent(<LarkTaskMessageContent content="归一化正文" rawMessage={invalidContentMessage} />);
  expect(messageText().textContent).toBe(invalidContentMessage.content);
});

test("displays the exact message_text separately from content JSON", async () => {
  mountContent(
    <LarkTaskMessageContent content={normalizedMessageText} rawMessage={deserializedCardMessage} />,
  );
  await expect
    .element(page.getByText("消息文本（{{message_text}}）", { exact: true }))
    .toBeVisible();
  await expect.element(page.getByText("消息内容（content JSON）", { exact: true })).toBeVisible();
  expect(page.getByTestId("lark-task-message-normalized-text").element().textContent).toBe(
    normalizedMessageText,
  );
  expect(messageText().textContent).toBe(JSON.stringify(deserializedCardBody, null, 2));
});

test("expands and copies message_text independently of both JSON views in a narrow column", async () => {
  await page.viewport(900, 1600);
  mountContent(
    <div data-testid="lark-message-text-preview">
      <LarkTaskMessageContent
        content={normalizedMessageText}
        rawMessage={deserializedCardMessage}
      />
    </div>,
    240,
  );
  const normalizedText = page.getByTestId("lark-task-message-normalized-text").element();
  expect(getComputedStyle(normalizedText).webkitLineClamp).toBe("3");
  const expand = page.getByRole("button", { name: "展开消息文本", exact: true });
  await expect.element(expand).toHaveAttribute("aria-expanded", "false");
  await expand.click();
  expect(getComputedStyle(normalizedText).webkitLineClamp).toBe("none");
  expect(getComputedStyle(messageText()).webkitLineClamp).toBe("3");
  expect(normalizedText.scrollWidth).toBeLessThanOrEqual(normalizedText.clientWidth);
  window.getSelection()?.selectAllChildren(normalizedText);
  expect(window.getSelection()?.toString()).toBe(normalizedMessageText);
  window.getSelection()?.removeAllRanges();

  await page.getByRole("button", { name: "展开消息内容", exact: true }).click();
  await page.getByRole("button", { name: "查看原始消息", exact: true }).click();
  expect(page.getByTestId("lark-task-message-json").element().textContent).toBe(
    JSON.stringify(deserializedCardMessage, null, 2),
  );
  await page.getByTestId("lark-message-text-preview").screenshot({
    path: "/tmp/paseo-lark-message-text-preview-20261205.png",
  });
  await page.getByRole("button", { name: "收起消息文本", exact: true }).click();
  expect(getComputedStyle(normalizedText).webkitLineClamp).toBe("3");
  expect(getComputedStyle(messageText()).webkitLineClamp).toBe("none");
  await expect.element(page.getByTestId("lark-task-message-json")).toBeVisible();
});

test("shows an empty message_text placeholder while retaining the content JSON controls", async () => {
  mountContent(<LarkTaskMessageContent content="" rawMessage={deserializedCardMessage} />);
  await expect.element(page.getByText("（无消息文本）", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "展开消息文本", exact: true }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "展开消息内容", exact: true }))
    .toBeVisible();
  expect(messageText().textContent).toBe(JSON.stringify(deserializedCardBody, null, 2));
});
