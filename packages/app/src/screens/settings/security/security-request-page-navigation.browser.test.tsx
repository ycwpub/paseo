import React, { useCallback, useState } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { page } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import { SettingsDetailNavigationHeader } from "@/screens/settings/settings-detail-navigation-header";
import {
  SecurityRequestPageHeader,
  SecurityRequestPageNavigationProvider,
  useSecurityRequestPageNavigation,
} from "./security-request-page-navigation";

// Navigation assertions exercise the real header; native SVG icons are external rendering adapters.
vi.mock("lucide-react-native", () => ({
  ArrowLeft: () => null,
  ShieldCheck: () => null,
}));

afterEach(cleanup);

function SettingsFrame({ title }: { title: string }) {
  const header = useSecurityRequestPageNavigation();
  const [detailOpen, setDetailOpen] = useState(false);
  const open = useCallback(() => setDetailOpen(true), []);
  const close = useCallback(() => setDetailOpen(false), []);
  return (
    <View>
      {header ? (
        <SettingsDetailNavigationHeader
          title={header.title}
          Icon={header.Icon}
          iconColor="#666666"
          onBack={header.onBack!}
        />
      ) : (
        <Text>安全页</Text>
      )}
      {detailOpen ? (
        <SecurityRequestPageHeader title={title} onBack={close} />
      ) : (
        <Button onPress={open}>查看请求页面</Button>
      )}
    </View>
  );
}

describe("security request page navigation", () => {
  it.each(["工具调用请求历史", "工具调用请求类型"])(
    "puts %s in the settings toolbar and returns to the previous security page",
    async (title) => {
      render(
        <SecurityRequestPageNavigationProvider>
          <SettingsFrame title={title} />
        </SecurityRequestPageNavigationProvider>,
      );
      await page.getByRole("button", { name: "查看请求页面" }).click();
      expect(screen.getByTestId("settings-detail-header-title").textContent).toBe(title);
      expect(screen.getAllByRole("button", { name: "返回" })).toHaveLength(1);
      expect(screen.queryByText("导航")).toBeNull();
      expect(screen.queryByRole("button", { name: "返回安全设置" })).toBeNull();

      await page.getByRole("button", { name: "返回", exact: true }).click();
      expect(screen.getByText("安全页").textContent).toBe("安全页");
      expect(screen.queryByTestId("settings-detail-navigation-header")).toBeNull();
    },
  );

  it("keeps the same back button available when embedded outside the settings toolbar", async () => {
    const onBack = vi.fn();
    render(<SecurityRequestPageHeader title="工具调用请求类型" onBack={onBack} />);
    expect(screen.getByTestId("settings-detail-header-title").textContent).toBe("工具调用请求类型");
    await page.getByRole("button", { name: "返回", exact: true }).click();
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
