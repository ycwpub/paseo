// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DaemonHelloRejectedError } from "@getpaseo/client/internal/daemon-client";
import type {
  ConnectionLinkImport,
  HostRuntimeStore,
  LinkPairing,
  LinkPairingResult,
} from "@/runtime/host-runtime";
import { PairLinkModal } from "./pair-link-modal";
import { PairScanContent } from "./scan";

const { submit, importConnectionLink, inputs, t } = vi.hoisted(() => ({
  submit: vi.fn<LinkPairing["submit"]>(),
  importConnectionLink: vi.fn<HostRuntimeStore["importConnectionLink"]>(),
  inputs: new Map<string, (value: string) => void>(),
  t: (key: string) => key,
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [],
  useHostMutations: () => ({ beginLinkPairing: () => ({ submit }) }),
  getHostRuntimeStore: () => ({ importConnectionLink }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t }) }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => true }));
vi.mock("@/constants/platform", () => ({ isWeb: false, getIsElectron: () => true }));
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  const { createElement } = await import("react");
  return {
    ...actual,
    View: ({ children }: { children: React.ReactNode }) => createElement("div", null, children),
    Text: ({ children }: { children: React.ReactNode }) => createElement("span", null, children),
    Alert: { alert: vi.fn() },
  };
});
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
  withUnistyles: (component: unknown) => component,
}));
vi.mock("lucide-react-native", () => ({ Link: () => null }));
vi.mock("expo-camera", async () => {
  const { createElement } = await import("react");
  return {
    useCameraPermissions: () => [{ granted: true }, vi.fn()],
    CameraView: ({ onBarcodeScanned }: { onBarcodeScanned: (result: { data: string }) => void }) =>
      createElement(
        "button",
        {
          type: "button",
          "data-testid": "camera-frame",
          onClick: () => onBarcodeScanned({ data: LINK }),
        },
        "Frame",
      ),
  };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("./direct-connection", () => ({ uriHostLabel: () => "paired-host" }));
vi.mock("@/components/adaptive-modal-sheet", async () => {
  const { createElement } = await import("react");
  return {
    AdaptiveModalSheet: ({
      visible,
      children,
      onClose,
    }: {
      visible: boolean;
      children: React.ReactNode;
      onClose: () => void;
    }) =>
      visible
        ? createElement(
            "div",
            null,
            createElement(
              "button",
              { type: "button", "data-testid": "sheet-close", onClick: onClose },
              "Close",
            ),
            children,
          )
        : null,
  };
});
vi.mock("@/components/ui/form-field", async () => {
  const { createElement, forwardRef } = await import("react");
  return {
    Field: ({ children }: { children: React.ReactNode }) => createElement("div", null, children),
    FormTextInput: forwardRef(
      (_props: { testID: string; onChangeText: (value: string) => void }, _ref) => {
        inputs.set(_props.testID, _props.onChangeText);
        return createElement("input", { "data-testid": _props.testID });
      },
    ),
  };
});
vi.mock("@/components/ui/button", async () => {
  const { createElement } = await import("react");
  return {
    Button: ({
      children,
      onPress,
      disabled,
      testID,
    }: {
      children: React.ReactNode;
      onPress: () => void;
      disabled: boolean;
      testID: string;
    }) =>
      createElement(
        "button",
        { type: "button", "data-testid": testID, onClick: onPress, disabled },
        children,
      ),
  };
});
vi.mock("@/hosts/host-refusal-body", async () => {
  const { createElement } = await import("react");
  return {
    HostRefusalInlineAlert: ({
      presentation,
    }: {
      presentation: { title: string; primaryAction: { kind: string } };
    }) =>
      createElement(
        "div",
        { "data-testid": "refusal", "data-action": presentation.primaryAction.kind },
        presentation.title,
      ),
  };
});

const LINK = "relay://relay.example:443/srv_pair?key=AAAA&ssl=true";
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  inputs.clear();
  submit.mockReset();
  importConnectionLink.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function render(onClose = vi.fn(), onSaved = vi.fn(), visible = true) {
  act(() => root.render(<PairLinkModal visible={visible} onClose={onClose} onSaved={onSaved} />));
}
function click(id: string) {
  act(() => container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click());
}
async function startPending() {
  let finish!: (outcome: LinkPairingResult) => void;
  submit.mockImplementation((_link, _password, options) => {
    options?.onAwaitingApproval?.();
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  act(() => inputs.get("pair-link-input")!(LINK));
  click("pair-link-submit");
  await act(async () => {
    await Promise.resolve();
  });
  return {
    finish,
    signal: submit.mock.calls[0]?.[2]?.signal,
  };
}

describe("active pairing modal cancellation wiring", () => {
  it("keeps Cancel enabled during pending approval and aborts before closing", async () => {
    const onClose = vi.fn();
    const onSaved = vi.fn();
    render(onClose, onSaved);
    const pending = await startPending();
    expect(
      container.querySelector<HTMLButtonElement>('[data-testid="pair-link-cancel"]')?.disabled,
    ).toBe(false);
    click("pair-link-cancel");
    expect(pending.signal?.aborted).toBe(true);
    expect(onClose).toHaveBeenCalledOnce();
    await act(async () =>
      pending.finish({
        status: "connected",
        serverId: "srv_pair",
        hostname: null,
        profile: {} as never,
      }),
    );
    expect(onSaved).not.toHaveBeenCalled();
  });

  it.each(["sheet-close", "hide", "unmount"])(
    "aborts on %s and rejects a late saved callback",
    async (close) => {
      const onSaved = vi.fn();
      render(vi.fn(), onSaved);
      const pending = await startPending();
      if (close === "sheet-close") click(close);
      if (close === "hide") render(vi.fn(), onSaved, false);
      if (close === "unmount") act(() => root.render(null));
      expect(pending.signal?.aborted).toBe(true);
      await act(async () =>
        pending.finish({
          status: "connected",
          serverId: "srv_pair",
          hostname: null,
          profile: {} as never,
        }),
      );
      expect(onSaved).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["password_required", ["password"], "enter_password"],
    ["incompatible_protocol", [], "update_app"],
  ] as const)("preserves %s presentation", async (reason, accepts, action) => {
    submit.mockRejectedValue(new DaemonHelloRejectedError({ reason, accepts: [...accepts] }));
    render();
    act(() => inputs.get("pair-link-input")!(LINK));
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="pair-link-submit"]')!.click();
    });
    expect(container.querySelector('[data-testid="refusal"]')?.getAttribute("data-action")).toBe(
      action,
    );
    expect(container.querySelector('[data-testid="pair-link-password-input"]') !== null).toBe(
      action === "enter_password",
    );
  });
});

describe("active scan screen runtime adapter", () => {
  it("forwards its owned signal to the public runtime and aborts it on unmount", async () => {
    let finish!: (outcome: ConnectionLinkImport) => void;
    importConnectionLink.mockImplementation((_link, _target, options) => {
      options?.onAwaitingApproval?.();
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const onConnected = vi.fn();
    act(() => root.render(<PairScanContent onConnected={onConnected} onClose={vi.fn()} />));
    click("camera-frame");
    const [link, target, options] = importConnectionLink.mock.calls[0]!;
    expect(link).toBe(LINK);
    expect(target).toBe("hostRoot");
    expect(options?.signal?.aborted).toBe(false);
    expect(container.textContent).toContain("pairing.link.awaitingApproval");
    click("camera-frame");
    expect(importConnectionLink).toHaveBeenCalledOnce();
    act(() => root.render(null));
    expect(options?.signal?.aborted).toBe(true);
    await act(async () => finish({ status: "connected", serverId: "srv_pair" }));
    expect(onConnected).not.toHaveBeenCalled();
  });
});
