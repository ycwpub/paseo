import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { preloadMarkdownParser } from "react-native-enriched-markdown";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { i18n } from "@/i18n/i18next";
import { AssistantMessage } from "./message";

const SKIP_MARKER = "<paseo-no-substitute-answer />";
const SKIP_REASON = "命中的是允许规则未匹配：该请求要求执行写操作。";
const SKIP_MARKER_WITH_REASON = `<paseo-no-substitute-answer>${SKIP_REASON}</paseo-no-substitute-answer>`;
const notices = {
  en: "No substitute reply was generated.\nThe model chose not to answer under the substitute rules. Send a specific question, or start a regular conversation.",
  "zh-CN": "本次未生成替身回答。\n模型按替身规则选择不回答。请补充具体问题，或新建普通会话。",
};
const noticesWithReason = {
  en: `No substitute reply was generated.\nThe model chose not to answer under the substitute rules.\nReason: ${SKIP_REASON}\nSend a specific question, or start a regular conversation.`,
  "zh-CN": `本次未生成替身回答。\n模型按替身规则选择不回答。\n原因：${SKIP_REASON}\n请补充具体问题，或新建普通会话。`,
};
const toast = { show: () => () => {}, copied: () => {}, error: () => {} };
let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;

function renderMessage(
  message: string,
  phase: "streaming" | "complete" = "complete",
  renderFullContent = false,
) {
  flushSync(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <ToastApiProvider api={toast}>
            <AssistantMessage
              occurrenceKey="substitute-reply"
              message={message}
              timestamp={0}
              phase={phase}
              renderFullContent={renderFullContent}
            />
          </ToastApiProvider>
        </I18nextProvider>
      </QueryClientProvider>,
    );
  });
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  await preloadMarkdownParser();
  queryClient = new QueryClient();
  container = document.createElement("div");
  container.style.width = "100%";
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  flushSync(() => root.unmount());
  queryClient.clear();
  container.remove();
  await page.viewport(1024, 768);
});

describe("substitute replies that intentionally skip answering", () => {
  it.each(["en", "zh-CN"] as const)(
    "shows the reason and next steps for a saved reply in %s",
    async (language) => {
      await i18n.changeLanguage(language);
      renderMessage(SKIP_MARKER);

      await vi.waitFor(() => expect(container.textContent).toBe(notices[language]));
      expect(container.querySelector('[data-testid="assistant-message"]')).not.toBeNull();
      expect(container.textContent).not.toContain(SKIP_MARKER);
    },
  );

  it("allows whitespace around the complete marker", async () => {
    renderMessage(` \n\t${SKIP_MARKER}\r\n `);
    await vi.waitFor(() => expect(container.textContent).toBe(notices.en));
  });

  it.each(["en", "zh-CN"] as const)(
    "shows the model's specific skip reason in %s",
    async (language) => {
      await i18n.changeLanguage(language);
      renderMessage(SKIP_MARKER_WITH_REASON);

      await vi.waitFor(() => expect(container.textContent).toBe(noticesWithReason[language]));
      expect(container.textContent).not.toContain("<paseo-no-substitute-answer>");
    },
  );

  it("shows a skip reason supplied in the marker attribute", async () => {
    renderMessage(`<paseo-no-substitute-answer reason="${SKIP_REASON}" />`);
    await vi.waitFor(() => expect(container.textContent).toBe(noticesWithReason.en));
  });

  it("shows the same explanation when rendering full content", async () => {
    renderMessage(SKIP_MARKER, "complete", true);
    await vi.waitFor(() => expect(container.textContent).toBe(notices.en));
  });

  it("shows a streamed marker once complete and keeps the explanation after the turn ends", async () => {
    renderMessage("<paseo-no-substitute", "streaming");
    expect(container.textContent).not.toContain(notices.en);

    renderMessage(SKIP_MARKER, "streaming");
    await vi.waitFor(() => expect(container.textContent).toBe(notices.en));

    renderMessage(SKIP_MARKER, "complete");
    await vi.waitFor(() => expect(container.textContent).toBe(notices.en));
  });

  it("renders the normal response if more prose arrives after a streamed marker", async () => {
    renderMessage(SKIP_MARKER, "streaming");
    await vi.waitFor(() => expect(container.textContent).toBe(notices.en));

    renderMessage(`${SKIP_MARKER}\n\nHere is the settlement result.`, "complete");
    await vi.waitFor(() => {
      expect(container.textContent).toContain("Here is the settlement result.");
      expect(container.textContent).not.toContain(notices.en);
    });
  });

  it.each([
    ["ordinary Markdown", "**The result is 2.**", "The result is 2."],
    ["inline code", `The marker is \`${SKIP_MARKER}\`.`, SKIP_MARKER],
    ["fenced code", `\`\`\`xml\n${SKIP_MARKER}\n\`\`\``, SKIP_MARKER],
    ["prose with the marker", `The result is 2.\n\n${SKIP_MARKER}`, "The result is 2."],
    ["an unrelated HTML tag", "<details>Ordinary details</details>", "Ordinary details"],
  ])("keeps %s on the Markdown rendering path", async (_name, message, visibleText) => {
    renderMessage(message);
    await vi.waitFor(() => expect(container.textContent).toContain(visibleText));
    expect(container.textContent).not.toContain(notices.en);
    expect(container.textContent).not.toContain(notices["zh-CN"]);
  });

  it.each([
    ["en", 360],
    ["zh-CN", 360],
    ["en", 1024],
    ["zh-CN", 1024],
  ] as const)("wraps the %s explanation within a %ipx viewport", async (language, width) => {
    await page.viewport(width, 768);
    await i18n.changeLanguage(language);
    renderMessage(SKIP_MARKER);

    await vi.waitFor(() => expect(container.textContent).toBe(notices[language]));
    const message = container.querySelector<HTMLElement>('[data-testid="assistant-message"]')!;
    const bounds = message.getBoundingClientRect();
    expect(bounds.width).toBeGreaterThan(0);
    expect(bounds.height).toBeGreaterThan(40);
    expect(message.scrollWidth).toBeLessThanOrEqual(message.clientWidth);
    expect(bounds.right).toBeLessThanOrEqual(window.innerWidth);
  });
});
