import React, { act, useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { RetainedPanelActivity } from "@/components/retained-panel";

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const HEADER = { title: "配置编辑" };

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("zh-CN");
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

describe("retained panel sheet dismissal", () => {
  it.each([true, false])(
    "removes the portal and finishes dismissal when leaving a panel (visible=%s)",
    async (visibleAtNavigation) => {
      let closes = 0;
      let dismissals = 0;
      let setActive: (active: boolean) => void = () => {};
      let setVisible: (visible: boolean) => void = () => {};

      function Screen() {
        const [active, updateActive] = useState(true);
        const [visible, updateVisible] = useState(true);
        setActive = updateActive;
        setVisible = updateVisible;
        const handleClose = useCallback(() => {
          closes += 1;
          updateVisible(false);
        }, []);
        const handleDismiss = useCallback(() => {
          dismissals += 1;
        }, []);
        return (
          <SafeAreaProvider>
            <RetainedPanelActivity active={active}>
              <AdaptiveModalSheet
                visible={visible}
                onClose={handleClose}
                onDismiss={handleDismiss}
                header={HEADER}
                testID="retained-sheet"
              >
                <div>编辑内容</div>
              </AdaptiveModalSheet>
            </RetainedPanelActivity>
          </SafeAreaProvider>
        );
      }

      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => root?.render(<Screen />));
      expect(document.querySelector('[data-testid="retained-sheet"]')).not.toBeNull();

      if (!visibleAtNavigation) {
        act(() => setVisible(false));
      }
      act(() => setActive(false));

      expect(document.querySelector('[data-testid="retained-sheet"]')).toBeNull();
      expect(closes).toBe(visibleAtNavigation ? 1 : 0);
      expect(dismissals).toBe(1);
      await new Promise((resolve) => window.setTimeout(resolve, 250));
      expect(dismissals).toBe(1);

      act(() => setActive(true));
      expect(document.querySelector('[data-testid="retained-sheet"]')).toBeNull();
      act(() => setVisible(true));
      expect(document.querySelector('[data-testid="retained-sheet"]')).not.toBeNull();
      act(() => setActive(false));
      expect(dismissals).toBe(2);
    },
  );
});
