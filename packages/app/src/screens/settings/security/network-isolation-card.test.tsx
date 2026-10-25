// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { NetworkIsolationCard } from "./network-isolation-card";
import type { useHelperInstall } from "./use-helper-install";

const features = vi.hoisted(() => ({ mac: true, ready: true }));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_host: string, feature: string) =>
    feature === "macSeatbeltNetworkIsolation" ? features.mac : features.ready,
}));
vi.mock("./helper-install-card", () => ({
  HelperInstallCard: () => <span>Linux helper 安装</span>,
}));
afterEach(cleanup);
const controller = {} as ReturnType<typeof useHelperInstall>;

test("shows macOS readiness and tool compatibility constraints without an install action", () => {
  features.mac = true;
  features.ready = true;
  render(<NetworkIsolationCard serverId="mac" controller={controller} />);
  expect(screen.getByText("macOS 网络隔离已就绪")).toBeTruthy();
  expect(screen.getByText(/不使用代理的程序无法联网/)).toBeTruthy();
  expect(screen.queryByText("Linux helper 安装")).toBeNull();
});

test("shows failed kernel self-checks and retains the Linux installation surface", () => {
  features.mac = true;
  features.ready = false;
  const view = render(<NetworkIsolationCard serverId="mac" controller={controller} />);
  expect(screen.getByText("macOS 网络隔离自检失败")).toBeTruthy();
  features.mac = false;
  view.rerender(<NetworkIsolationCard serverId="linux" controller={controller} />);
  expect(screen.getByText("Linux helper 安装")).toBeTruthy();
});
