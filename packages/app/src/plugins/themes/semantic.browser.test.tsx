import React, { act, type ElementType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Text } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PluginThemeContribution } from "@getpaseo/plugin";
import type { Theme } from "@/styles/theme";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { WorkspaceRowBadge } from "../workspace-row-badge-items/kit";
import { buildPluginTheme } from "./build";
import { UserMessage, Notification } from "@/components/message";
import { WEB_RENDERERS } from "@/components/markdown/renderers.web";
import { MenuRoot, MenuTrigger, MenuSurface, MenuItem } from "@/components/ui/menu";
import { ToastProvider } from "@/contexts/toast-context";
import { UserMessageExpansionContext } from "@/components/user-message/expansion-context";
import { createUserMessageExpansion } from "@/components/user-message/expansion";
import { FormTextInput } from "@/components/ui/form-field";
import { Autocomplete } from "@/components/ui/autocomplete";
import { ComboboxItem } from "@/components/ui/combobox";

const { contribution } = vi.hoisted(() => ({
  contribution: {
    id: "independent-rendering",
    name: "Independent rendering",
    appearance: "light",
    colors: {
      background: "#101112",
      foreground: "#f1f2f3",
      raised: "#202122",
      control: "#303132",
      border: "#404142",
      accent: "#505152",
      mutedForeground: "#909192",
      ring: "#606162",
      elevated: "#212223",
      bubbleUser: "#313233",
      code: "#414243",
      foregroundInverse: "#a1a2a3",
      accentForeground: "#b1b2b3",
      surfaceHover: "#515253",
      surfaceSelected: "#616263",
      borderAccent: "#717273",
      statusSuccess: "#123456",
      statusWarning: "#234567",
      statusDanger: "#345678",
      statusInfo: "#456789",
    },
  } satisfies PluginThemeContribution,
}));

vi.mock("react-native-unistyles", async (importOriginal) => {
  const bridge = await importOriginal<typeof import("react-native-unistyles")>();
  const builder = await import("./build");
  const theme = builder.buildPluginTheme(contribution);
  type Mapping = (theme: Theme, runtime: object) => Record<string, unknown>;
  function isFactory<T>(styles: T | ((theme: Theme) => T)): styles is (theme: Theme) => T {
    return typeof styles === "function";
  }
  return {
    ...bridge,
    StyleSheet: {
      ...bridge.StyleSheet,
      create: <T,>(styles: T | ((theme: Theme) => T)) =>
        isFactory(styles) ? styles(theme) : styles,
    },
    useUnistyles: () => ({ theme, rt: {}, breakpoint: undefined }),
    withUnistyles: (Component: ElementType, mapping?: Mapping) =>
      function ThemedComponent({ uniProps, ...props }: { uniProps?: Mapping }) {
        return React.createElement(Component, {
          ...mapping?.(theme, {}),
          ...uniProps?.(theme, {}),
          ...props,
        });
      },
  };
});

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function render(node: ReactNode) {
  act(() => root.render(node));
}

function element(testID: string): HTMLElement {
  const result = document.querySelector(`[data-testid="${testID}"]`);
  if (!(result instanceof HTMLElement)) throw new Error(`${testID} did not render`);
  return result;
}

function label(testID: string): HTMLElement {
  const result = element(testID).querySelector("[dir]");
  if (!(result instanceof HTMLElement)) throw new Error(`${testID} label did not render`);
  return result;
}

const noop = () => {};
const autocompleteOptions = [{ id: "one", label: "One", icon: "command" }] as const;
const pickerTrailingAction = React.createElement(Text, null, "Action");

it("renders accent foreground independently from inverse and canvas text", () => {
  render(
    <Button testID="accent-action" variant="default">
      Accent action
    </Button>,
  );
  expect(getComputedStyle(element("accent-action")).backgroundColor).toBe("rgb(80, 81, 82)");
  expect(getComputedStyle(label("accent-action")).color).toBe("rgb(177, 178, 179)");
});

it("renders inverse text on solid destructive actions", () => {
  render(
    <Button testID="danger-action" variant="destructive">
      Danger action
    </Button>,
  );
  expect(getComputedStyle(element("danger-action")).backgroundColor).toBe("rgb(52, 86, 120)");
  expect(getComputedStyle(label("danger-action")).color).toBe("rgb(161, 162, 163)");
});

it.each([
  ["success", "rgb(18, 52, 86)"],
  ["warning", "rgb(35, 69, 103)"],
  ["error", "rgb(52, 86, 120)"],
] as const)(
  "renders the contributed %s signal and its translucent badge fill",
  (variant, expected) => {
    render(<StatusBadge label="Status" variant={variant} />);
    const badge = container.firstElementChild;
    if (!(badge instanceof HTMLElement)) throw new Error("StatusBadge did not render");
    const text = badge.lastElementChild;
    if (!(text instanceof HTMLElement)) throw new Error("StatusBadge label did not render");
    expect(getComputedStyle(text).color).toBe(expected);
    const fill = getComputedStyle(badge).backgroundColor;
    expect(fill).toBe(expected.replace("rgb(", "rgba(").replace(")", ", 0.12)"));
  },
);

it("uses the distinct elevated role in a real floating tooltip", async () => {
  render(
    <Tooltip defaultOpen>
      <TooltipTrigger testID="tooltip-trigger">
        <Text>Trigger</Text>
      </TooltipTrigger>
      <TooltipContent testID="floating-tooltip">
        <Text>Floating content</Text>
      </TooltipContent>
    </Tooltip>,
  );
  await expect
    .poll(() => getComputedStyle(element("floating-tooltip")).backgroundColor)
    .toBe("rgb(33, 34, 35)");
  expect(buildPluginTheme(contribution).colors.surface1).toBe("#202122");
});

it("renders the contributed info signal in the host workspace badge", () => {
  render(<WorkspaceRowBadge label="Working" tone="info" />);
  const text = container.querySelector("[dir]");
  if (!(text instanceof HTMLElement)) throw new Error("Workspace badge label did not render");
  expect(getComputedStyle(text).color).toBe("rgb(69, 103, 137)");
});

it("renders user bubbles independently from neutral controls", () => {
  const expansion = createUserMessageExpansion();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <UserMessageExpansionContext.Provider value={expansion}>
          <UserMessage itemId="theme-message" message="Themed message" timestamp={0} isPending />
        </UserMessageExpansionContext.Provider>
      </ToastProvider>
    </QueryClientProvider>,
  );
  const content = element("user-message").firstElementChild;
  const bubble = content?.firstElementChild;
  if (!(bubble instanceof HTMLElement)) throw new Error("User bubble did not render");
  expect(getComputedStyle(bubble).backgroundColor).toBe("rgb(49, 50, 51)");
});

it("renders the web highlighted fence on the contributed code surface", () => {
  const CodeBlock = WEB_RENDERERS.codeBlock;
  if (!CodeBlock) throw new Error("Web fence renderer is missing");
  render(
    <ToastProvider>
      <CodeBlock code="plain code" language="" />
    </ToastProvider>,
  );
  const surface = container.querySelector("[data-pmono]");
  if (!(surface instanceof HTMLElement)) throw new Error("Code surface did not render");
  expect(getComputedStyle(surface).backgroundColor).toBe("rgb(65, 66, 67)");
});

it("renders menu elevation and hover independently from raised and control surfaces", async () => {
  render(
    <MenuRoot>
      <MenuTrigger testID="menu-trigger">
        <Text>Open menu</Text>
      </MenuTrigger>
      <MenuSurface testID="theme-menu">
        <MenuItem testID="theme-menu-item" onSelect={noop}>
          Menu action
        </MenuItem>
      </MenuSurface>
    </MenuRoot>,
  );
  act(() => element("menu-trigger").click());
  await expect
    .poll(() => getComputedStyle(element("theme-menu")).backgroundColor)
    .toBe("rgb(33, 34, 35)");
  act(() =>
    element("theme-menu-item").dispatchEvent(new PointerEvent("pointerover", { bubbles: true })),
  );
  await expect
    .poll(() => getComputedStyle(element("theme-menu-item")).backgroundColor)
    .toBe("rgb(81, 82, 83)");
});

it.each([
  ["info", "rgb(69, 103, 137)"],
  ["warning", "rgb(35, 69, 103)"],
  ["error", "rgb(52, 86, 120)"],
] as const)("renders the contributed %s notification signal", (level, color) => {
  render(<Notification level={level} message="Notice" />);
  const notice = container.firstElementChild;
  if (!(notice instanceof HTMLElement)) throw new Error("Notification did not render");
  expect(getComputedStyle(notice).backgroundColor).toBe(
    color.replace("rgb(", "rgba(").replace(")", ", 0.12)"),
  );
});

it("uses the contributed focus ring on real form controls", () => {
  render(<FormTextInput testID="theme-input" placeholder="Theme input" />);
  act(() => element("theme-input").focus());
  expect(getComputedStyle(element("theme-input-container")).borderColor).toBe("rgb(96, 97, 98)");
});

it("uses elevation and selection roles in the composer autocomplete", () => {
  render(<Autocomplete options={autocompleteOptions} selectedIndex={0} onSelect={noop} />);
  const panel = container.firstElementChild;
  if (!(panel instanceof HTMLElement)) throw new Error("Autocomplete did not render");
  expect(getComputedStyle(panel).backgroundColor).toBe("rgb(33, 34, 35)");
  const row = panel.querySelector('[aria-label="One"]');
  if (!(row instanceof HTMLElement)) throw new Error("Autocomplete row did not render");
  expect(getComputedStyle(row).backgroundColor).toBe("rgb(97, 98, 99)");
});

it("uses the hover role in elevated picker rows", () => {
  render(
    <ComboboxItem
      testID="picker-row"
      label="One"
      trailingAction={pickerTrailingAction}
      elevated
      onPress={noop}
    />,
  );
  act(() =>
    element("picker-row").dispatchEvent(new PointerEvent("pointerover", { bubbles: true })),
  );
  const row = element("picker-row").parentElement;
  if (!row) throw new Error("Picker row did not render");
  expect(getComputedStyle(row).backgroundColor).toBe("rgb(81, 82, 83)");
});
