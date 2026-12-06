/** @vitest-environment jsdom */
/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Lightweight input doubles bind DOM change events to their supplied callback. */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkflowScriptSchema } from "@getpaseo/protocol/workflow/types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
  }: {
    children: React.ReactNode;
    onPress: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress} disabled={disabled}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({ label, children }: { label: string; children: React.ReactNode }) => (
    <div>
      {label}
      {children}
    </div>
  ),
}));
vi.mock("./workflow-text-input", () => ({
  WorkflowTextInput: ({
    value,
    onChangeText,
    testID,
  }: {
    value: string;
    onChangeText: (value: string) => void;
    testID?: string;
  }) => (
    <textarea
      data-testid={testID}
      value={value}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("./workflow-expandable-readonly-value", () => ({
  WorkflowExpandableReadonlyValue: ({ label, value }: { label: string; value: string | null }) => (
    <div>
      {label}: {value}
    </div>
  ),
}));
import { WorkflowSimulationPanel } from "./workflow-simulation-panel";

const script = WorkflowScriptSchema.parse({
  apiVersion: "paseo.sh/workflow/v1",
  kind: "Workflow",
  version: 1,
  name: "Unsaved simulation",
  steps: [{ id: "probe", type: "bash", initialCommand: "touch must-not-run" }],
});
const changedScript = { ...script, name: "Changed draft" };
afterEach(cleanup);

it("runs the shared simulator from current input and shows blocked trace without a mock", async () => {
  render(<WorkflowSimulationPanel script={script} inputJson='{"value":1}' />);
  fireEvent.click(screen.getByTestId("workflow-simulate"));
  await waitFor(() =>
    expect(screen.getByTestId("workflow-simulation-result").textContent).toContain("Blocked"),
  );
  expect(screen.getByTestId("workflow-simulation-trace").textContent).toContain("probe");
  expect(screen.getByTestId("workflow-simulation-trace").textContent).toContain('"value": 1');
  expect(screen.getByTestId("workflow-simulation-result").textContent).toContain("explicit mock");
  expect(screen.getByTestId("workflow-simulation-limitations").textContent).toContain(
    "never executed",
  );
});

it("accepts explicit mocks, exposes output and invalidates results when inputs or draft change", async () => {
  const view = render(<WorkflowSimulationPanel script={script} inputJson="{}" />);
  fireEvent.change(screen.getByTestId("workflow-simulation-mocks"), {
    target: { value: '{"probe":{"data":{"answer":42}}}' },
  });
  fireEvent.click(screen.getByTestId("workflow-simulate"));
  await waitFor(() =>
    expect(screen.getByTestId("workflow-simulation-result").textContent).toContain("Completed"),
  );
  expect(screen.getByTestId("workflow-simulation-result").textContent).toContain('"answer": 42');
  expect(screen.getByTestId("workflow-simulation-result").textContent).toContain("Mocked");
  view.rerender(<WorkflowSimulationPanel script={script} inputJson='{"different":true}' />);
  expect(screen.queryByTestId("workflow-simulation-result")).toBeNull();
  fireEvent.click(screen.getByTestId("workflow-simulate"));
  await waitFor(() => expect(screen.queryByTestId("workflow-simulation-result")).not.toBeNull());
  view.rerender(<WorkflowSimulationPanel script={changedScript} inputJson='{"different":true}' />);
  expect(screen.queryByTestId("workflow-simulation-result")).toBeNull();
});

it("shows invalid mock JSON without a completed or fake output panel", async () => {
  render(<WorkflowSimulationPanel script={script} inputJson="{}" />);
  fireEvent.change(screen.getByTestId("workflow-simulation-mocks"), { target: { value: "{" } });
  fireEvent.click(screen.getByTestId("workflow-simulate"));
  await waitFor(() => expect(screen.queryByTestId("workflow-simulation-error")).not.toBeNull());
  expect(screen.queryByTestId("workflow-simulation-result")).toBeNull();
});

it("passes selected direct node input and clears results on mock/target changes", async () => {
  const inputJson = JSON.stringify({
    data: { n: 4 },
    origin_input: {},
    workflow: { var: {} },
    node: { var: {} },
  });
  const view = render(
    <WorkflowSimulationPanel
      script={script}
      inputJson={inputJson}
      targetNodeId="probe"
      targetInputMode="node_input"
    />,
  );
  fireEvent.change(screen.getByTestId("workflow-simulation-mocks"), {
    target: { value: '{"probe":{"data":{}}}' },
  });
  fireEvent.click(screen.getByTestId("workflow-simulate"));
  await waitFor(() =>
    expect(screen.getByTestId("workflow-simulation-result").textContent).toContain("Completed"),
  );
  expect(screen.getByTestId("workflow-simulation-trace").textContent).toContain('"n": 4');
  fireEvent.change(screen.getByTestId("workflow-simulation-mocks"), { target: { value: "{}" } });
  expect(screen.queryByTestId("workflow-simulation-result")).toBeNull();
  view.rerender(<WorkflowSimulationPanel script={script} inputJson={inputJson} />);
  expect(screen.queryByTestId("workflow-simulation-result")).toBeNull();
});
