import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { I18nextProvider } from "react-i18next";
import { i18n } from "@/i18n/i18next";
import { QueuedMessageList } from "./queued-message-list";

(globalThis as typeof globalThis & { React: typeof React }).React = React;
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
const container = document.createElement("div");
document.body.appendChild(container);
const root = createRoot(container);
afterEach(() => act(() => root.render(null)));

test("renders remote identities and ordinary accessible actions without local attachments", async () => {
  await i18n.changeLanguage("en");
  const edits = recorder();
  act(() =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <QueuedMessageList
          messages={[
            { id: "bot:om_a", text: "remote question", sourceLabel: "Lark", testID: "remote-a" },
          ]}
          disabled={false}
          onEdit={edits.record}
          onRemove={noop}
          onMove={noop}
          onReorder={noop}
          onSteer={asyncNoop}
        />
      </I18nextProvider>,
    ),
  );
  expect(container.querySelector('[data-testid="remote-a"]')?.textContent).toContain("Lark");
  const edit = container.querySelector('[aria-label="Edit queued message"]') as HTMLElement;
  act(() => edit.click());
  expect(edits.values).toEqual(["bot:om_a"]);
  expect(container.querySelector('[aria-label="Remove queued message"]')).not.toBeNull();
  expect(container.querySelector('[aria-label="Steer"]')).not.toBeNull();
  expect(container.querySelector('[aria-label="Drag to reorder queued message"]')).not.toBeNull();
});

function noop() {}
async function asyncNoop() {}
function recorder() {
  const values: string[] = [];
  return {
    values,
    record: (id: string) => {
      values.push(id);
    },
  };
}
