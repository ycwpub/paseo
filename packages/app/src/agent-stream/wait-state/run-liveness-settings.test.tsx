// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RunLivenessSettings } from "./run-liveness-settings";
const f = vi.hoisted(() => ({
  supported: true,
  config: { enabled: true, inactivityMs: 120000, checkIntervalMs: 1000 },
  configure: vi.fn(async (config: unknown) => ({ config })),
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => f.supported }));
vi.mock("./use-run-liveness-binding", () => {
  const binding = {
    isCurrent: () => true,
    client: {
      getRunLivenessConfig: async () => ({ config: f.config }),
      configureRunLiveness: f.configure,
    },
  };
  return {
    useRunLivenessBinding: () => ({
      supported: f.supported,
      binding: f.supported ? binding : null,
    }),
  };
});
afterEach(() => {
  cleanup();
  f.configure.mockClear();
});
it("R1 mounted host settings reads actual threshold, rejects invalid input and saves exact config", async () => {
  const view = render(<RunLivenessSettings serverId="host" />);
  await waitFor(() =>
    expect(view.getByLabelText("Inactivity milliseconds")).toHaveProperty("value", "120000"),
  );
  fireEvent.change(view.getByLabelText("Inactivity milliseconds"), { target: { value: "0" } });
  fireEvent.click(view.getByText("Save liveness settings"));
  await waitFor(() => expect(view.getByRole("alert").textContent).toContain("positive"));
  expect(f.configure).not.toHaveBeenCalled();
  fireEvent.change(view.getByLabelText("Inactivity milliseconds"), { target: { value: "4321" } });
  fireEvent.click(view.getByText("Save liveness settings"));
  await waitFor(() =>
    expect(f.configure).toHaveBeenCalledWith({ ...f.config, inactivityMs: 4321 }),
  );
  view.unmount();
  f.supported = false;
  const old = render(<RunLivenessSettings serverId="host" />);
  expect(old.queryByText("Run liveness")).toBeNull();
  f.supported = true;
});
