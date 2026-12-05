// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { HelperInstallCard } from "./helper-install-card";
import type { useHelperInstall } from "./use-helper-install";
import type { TerminalEmulatorProps } from "@/components/terminal-emulator-contract";

const terminal = vi.hoisted(() => ({
  clear: vi.fn(),
  writeOutput: vi.fn(),
  input: (_data: string) => {},
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "remote", label: "开发机 Linux" }],
}));
vi.mock("./helper-authorization-emulator", async () => {
  const react = await import("react");
  return {
    default: ({
      ref,
      onInput,
      onRendererReadyChange,
      streamKey,
      scrollbackLines,
      supportsTerminalInputModeReplay,
    }: TerminalEmulatorProps) => {
      react.useImperativeHandle(ref, () => ({
        clear: terminal.clear,
        writeOutput: terminal.writeOutput,
        restoreOutput: terminal.writeOutput,
        replay: async () => {},
        renderSnapshot: () => {},
        paste: () => {},
        copySelection: async () => "",
        claimSize: () => {},
        showKeyboard: () => {},
        blur: () => {},
      }));
      react.useEffect(() => {
        if (onInput) terminal.input = onInput;
        onRendererReadyChange?.({ streamKey, isReady: true });
      }, [streamKey, onInput, onRendererReadyChange]);
      expect(scrollbackLines).toBe(0);
      expect(supportsTerminalInputModeReplay).toBe(false);
      return null;
    },
  };
});
afterEach(cleanup);

function controller(
  overrides: Partial<ReturnType<typeof useHelperInstall>> = {},
): ReturnType<typeof useHelperInstall> {
  return {
    state: { supported: true, ready: false, path: null, reason: "未安装", task: null },
    error: null,
    busy: false,
    advertised: true,
    connected: true,
    canEnableProxy: false,
    helper: undefined,
    start: vi.fn(),
    cancel: vi.fn(),
    refresh: vi.fn(),
    running: false,
    ...overrides,
  };
}

test("identifies the target Host and only offers on-demand installation", () => {
  render(<HelperInstallCard serverId="remote" controller={controller()} />);
  expect(screen.getByText(/开发机 Linux/)).toBeTruthy();
  expect(screen.getByText("安装 helper")).toBeTruthy();
  expect(screen.getByText(/密码/)).toBeTruthy();
});
test("attaches only after the terminal is ready and clears live output on disconnect", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const remove = vi.fn();
  const helper = {
    subscribe: vi.fn(async () => ({ state: null, error: null })),
    onOutput: vi.fn(() => remove),
    input: vi.fn(),
    resize: vi.fn(),
  } as unknown as NonNullable<ReturnType<typeof useHelperInstall>["helper"]>;
  const view = render(
    <HelperInstallCard
      serverId="remote"
      controller={controller({
        running: true,
        helper,
        state: {
          supported: true,
          ready: false,
          path: null,
          reason: "",
          task: { id, phase: "awaiting_authorization", error: null },
        },
      })}
    />,
  );
  await waitFor(() => expect(helper.subscribe).toHaveBeenCalledExactlyOnceWith(id));
  terminal.input("secret\n");
  expect(helper.input).toHaveBeenCalledExactlyOnceWith(id, "secret\n");
  view.rerender(
    <HelperInstallCard
      serverId="remote"
      controller={controller({
        connected: false,
        running: false,
        state: null,
      })}
    />,
  );
  expect(remove).toHaveBeenCalledOnce();
  expect(terminal.clear).toHaveBeenCalled();
});
test("shows success without automatically enabling the proxy", () => {
  render(
    <HelperInstallCard
      serverId="remote"
      controller={controller({
        state: {
          supported: true,
          ready: true,
          path: "/usr/local/libexec/paseo/paseo-network-helper",
          reason: "",
          task: null,
        },
      })}
    />,
  );
  expect(screen.getByText(/helper 已就绪/)).toBeTruthy();
  expect(screen.queryByText("安装 helper")).toBeNull();
});
test("offers an upgrade message for old Hosts and no install action for unsupported Hosts", () => {
  const view = render(
    <HelperInstallCard serverId="remote" controller={controller({ advertised: false })} />,
  );
  expect(screen.getByText(/升级/)).toBeTruthy();
  expect(screen.queryByText("安装 helper")).toBeNull();
  view.rerender(
    <HelperInstallCard
      serverId="remote"
      controller={controller({
        state: { supported: false, ready: false, path: null, reason: "不支持", task: null },
      })}
    />,
  );
  expect(screen.queryByText("安装 helper")).toBeNull();
});

test("invalid explicit configuration exposes the actual install target and blocks ineffective retries", () => {
  render(
    <HelperInstallCard
      serverId="remote"
      controller={controller({
        state: {
          supported: true,
          ready: false,
          path: "/old/helper",
          reason: "missing",
          task: null,
          installationBlockedReason: "请移除 PASEO_LINUX_NETWORK_HELPER_PATH 再刷新",
        },
      })}
    />,
  );
  expect(screen.getByText(/安装路径：\/usr\/local\/libexec/)).toBeTruthy();
  expect(screen.getByText(/请移除 PASEO_LINUX_NETWORK_HELPER_PATH/)).toBeTruthy();
  expect(screen.queryByText("安装 helper")).toBeNull();
});
