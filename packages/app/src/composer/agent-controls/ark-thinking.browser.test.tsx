import React, { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ArkAgent } from "@getpaseo/protocol/ark-models";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { arkThinkingModelFields } from "../../../../server/src/server/ark/ark-thinking-options";
import { ComposerControls } from "./composer-control";
import { useAgentControlItems } from "./control-items";
import { resolveComposerControlPresentation } from "./layout";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(cleanup);
const toast = { error: vi.fn() } as unknown as ToastApi;
const frameStyle = { width: 600, height: 200 } as const;

function ArkControls({ agent, onChange }: { agent: ArkAgent; onChange: (id: string) => void }) {
  const model = arkThinkingModelFields(agent, {
    endpoint: "ep-opaque",
    name: "deepseek-v4-1-flash",
    metadata: { model: "ark-thinking/ep-opaque" },
  });
  const [selectedId, setSelectedId] = useState(model.thinkingOptions?.[0]?.id);
  const [openId, setOpenId] = useState<string | null>(null);
  const items = useAgentControlItems({
    surface: "toolbar",
    presentation: resolveComposerControlPresentation("full"),
    thinking: model.thinkingOptions
      ? {
          options: model.thinkingOptions,
          selectedId,
          displayLabel: selectedId ?? "",
          onSelect: (id) => {
            setSelectedId(id);
            onChange(id);
          },
        }
      : null,
    optionControls: undefined,
  });
  return (
    <ToastApiProvider api={toast}>
      <div style={frameStyle}>
        <ComposerControls
          items={items.thinking}
          surface="toolbar"
          openId={openId}
          onOpenIdChange={setOpenId}
        />
      </div>
    </ToastApiProvider>
  );
}

test.each(["codex", "traecli"] as const)(
  "%s Ark DeepSeek shows a thinking selector and selects max/none",
  async (agent) => {
    const onChange = vi.fn();
    render(<ArkControls agent={agent} onChange={onChange} />);
    const selector = screen.getByTestId("agent-thinking-selector");
    expect(selector.getBoundingClientRect().width).toBeGreaterThan(0);
    expect(selector.textContent).toContain("high");
    fireEvent.click(selector);
    await waitFor(() => expect(screen.getByText("max")).toBeDefined());
    fireEvent.click(screen.getByText("max"));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith("max"));
    expect(selector.textContent).toContain("max");
    fireEvent.click(selector);
    await waitFor(() => expect(screen.getByText("none")).toBeDefined());
    fireEvent.click(screen.getByText("none"));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith("none"));
    expect(selector.textContent).toContain("none");
  },
);
