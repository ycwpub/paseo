// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ChannelTabs } from "./channel-tabs";

afterEach(cleanup);

test("channels expose independent selected tabs and select WeChat", () => {
  const onChange = vi.fn();
  render(<ChannelTabs value="lark" onChange={onChange} />);
  expect(screen.getByRole("tab", { name: "飞书" }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tab", { name: "微信" }).getAttribute("aria-selected")).toBe("false");
  fireEvent.click(screen.getByRole("tab", { name: "微信" }));
  expect(onChange).toHaveBeenCalledWith("wecom");
});
