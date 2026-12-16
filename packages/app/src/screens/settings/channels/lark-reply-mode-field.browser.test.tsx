import React, { useCallback, useState } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { LarkReplyMode } from "@getpaseo/protocol/channel/lark/reply-mode";
import { LarkReplyModeField } from "./lark-reply-mode-field";

const modes = [
  ["thread", "话题回复"],
  ["direct", "直接回复"],
  ["quote", "引用回复"],
] as const;

afterEach(cleanup);

function ReplyModeForm({
  initial,
  onChange,
}: {
  initial: LarkReplyMode;
  onChange: (value: LarkReplyMode) => void;
}) {
  const [value, setValue] = useState(initial);
  const change = useCallback(
    (next: LarkReplyMode) => {
      setValue(next);
      onChange(next);
    },
    [onChange],
  );
  return <LarkReplyModeField value={value} onChange={change} />;
}

test.each(modes)("reply dropdown restores %s and offers all three modes", async (value, label) => {
  const change = vi.fn();
  render(
    <SafeAreaProvider>
      <ReplyModeForm initial={value} onChange={change} />
    </SafeAreaProvider>,
  );
  await page.getByRole("button", { name: `回复方式 (${label})`, exact: true }).click();
  for (const [, option] of modes) {
    await expect.element(page.getByRole("button", { name: option, exact: true })).toBeVisible();
  }
  const [nextValue, nextLabel] =
    modes[(modes.findIndex(([mode]) => mode === value) + 1) % modes.length];
  await page.getByRole("button", { name: nextLabel, exact: true }).click();
  expect(change).toHaveBeenCalledWith(nextValue);
  await expect
    .element(page.getByRole("button", { name: `回复方式 (${nextLabel})`, exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: nextLabel, exact: true }))
    .not.toBeInTheDocument();
});

test.each([
  { disabled: true, supported: true },
  { disabled: false, supported: false },
])("reply dropdown respects availability %j", async (availability) => {
  const change = vi.fn();
  render(
    <SafeAreaProvider>
      <LarkReplyModeField value="quote" onChange={change} {...availability} />
    </SafeAreaProvider>,
  );
  await expect
    .element(page.getByRole("button", { name: "回复方式 (引用回复)", exact: true }))
    .toBeDisabled();
  expect(change).not.toHaveBeenCalled();
  if (!availability.supported) {
    await expect
      .element(page.getByText("请更新主机端后设置回复方式。", { exact: true }))
      .toBeVisible();
  }
});
