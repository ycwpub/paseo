import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { WorkflowScript, WorkflowTargetInputMode } from "@getpaseo/protocol/workflow/types";
import {
  simulateWorkflow,
  WorkflowSimulationMocksSchema,
  type WorkflowSimulationResult,
} from "@getpaseo/protocol/workflow/simulation";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/form-field";
import { WorkflowTextInput } from "./workflow-text-input";
import { WorkflowExpandableReadonlyValue } from "./workflow-expandable-readonly-value";

const LIMITATION_KEYS = ["external", "resources", "runtime", "parallel", "budget"] as const;
const STATUS_DEFAULTS = {
  completed: "Completed (simulation only)",
  blocked: "Blocked",
  failed: "Failed",
  mocked: "Mocked",
  simulated: "Simulated",
} as const;

export function WorkflowSimulationPanel({
  script,
  inputJson,
  targetNodeId,
  targetInputMode,
}: {
  script: WorkflowScript;
  inputJson: string;
  targetNodeId?: string;
  targetInputMode?: WorkflowTargetInputMode;
}): ReactElement {
  const { t } = useTranslation();
  const [mockJson, setMockJson] = useState("{}");
  const [outcome, setOutcome] = useState<{ key: string; result: WorkflowSimulationResult } | null>(
    null,
  );
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const generation = useRef(0);
  const key = useMemo(
    () => JSON.stringify([script, inputJson, targetNodeId, targetInputMode, mockJson]),
    [script, inputJson, targetNodeId, targetInputMode, mockJson],
  );
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  const simulate = useCallback(async () => {
    const request = ++generation.current;
    setPendingKey(key);
    setOutcome(null);
    setFailure(null);
    try {
      const mocks = WorkflowSimulationMocksSchema.parse(JSON.parse(mockJson));
      const result = await simulateWorkflow({
        script,
        inputPayload: inputJson,
        targetNodeId: targetNodeId || undefined,
        targetInputMode: targetNodeId ? targetInputMode : undefined,
        mocks,
        maxSteps: 200,
        maxIterations: 200,
      });
      if (request === generation.current) setOutcome({ key, result });
    } catch (error) {
      if (request === generation.current)
        setFailure({ key, message: error instanceof Error ? error.message : String(error) });
    } finally {
      if (request === generation.current) setPendingKey(null);
    }
  }, [key, mockJson, script, inputJson, targetNodeId, targetInputMode]);
  const onSimulate = useCallback(() => {
    void simulate();
  }, [simulate]);
  const result = outcome?.key === key ? outcome.result : null;
  const error = failure?.key === key ? failure.message : null;
  const traceText =
    result?.trace
      .map((entry) =>
        [
          `${entry.stepId} [${entry.iterationPath.join(".")}] (${entry.stepType}): ${t(`workflows.simulation.status.${entry.status}`, { defaultValue: STATUS_DEFAULTS[entry.status] })}`,
          JSON.stringify(entry, null, 2),
        ].join("\n"),
      )
      .join("\n\n") ?? "";

  return (
    <View style={styles.container} testID="workflow-simulation-panel">
      <Text style={styles.title}>
        {t("workflows.simulation.title", { defaultValue: "Workflow Simulation" })}
      </Text>
      <Text style={styles.hint}>
        {t("workflows.simulation.hint", {
          defaultValue:
            "Simulate the current draft and run input without saving or starting a run. External nodes need explicit mocks; missing mocks block the path. UI budget: 200 steps and 200 iterations. Use absolute filePath values.",
        })}
      </Text>
      <Field
        label={t("workflows.simulation.mocks", { defaultValue: "Mock Results (JSON)" })}
        hint={t("workflows.simulation.mocksHint", {
          defaultValue:
            'Map node IDs to result envelopes: {"probe":{"data":{"answer":42}}}. Use an array of envelopes for successive visits in loops. No mock output is generated automatically.',
        })}
      >
        <WorkflowTextInput
          value={mockJson}
          onChangeText={setMockJson}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
          textAlignVertical="top"
          style={styles.mockInput}
          testID="workflow-simulation-mocks"
        />
      </Field>
      <Button
        variant="outline"
        size="sm"
        onPress={onSimulate}
        loading={pendingKey === key}
        disabled={pendingKey === key}
        testID="workflow-simulate"
      >
        {t("workflows.simulation.action", { defaultValue: "Simulate" })}
      </Button>
      {error ? (
        <Text style={styles.error} selectable testID="workflow-simulation-error">
          {error}
        </Text>
      ) : null}
      {result ? (
        <View style={styles.result} testID="workflow-simulation-result">
          <Text style={styles.title}>
            {t(`workflows.simulation.status.${result.status}`, {
              defaultValue: STATUS_DEFAULTS[result.status],
            })}
          </Text>
          {result.error ? (
            <Text style={styles.error} selectable>
              {result.error}
            </Text>
          ) : null}
          <Field label={t("workflows.simulation.output", { defaultValue: "Simulated Output" })}>
            <WorkflowExpandableReadonlyValue
              label={t("workflows.simulation.output", { defaultValue: "Simulated Output" })}
              value={JSON.stringify(result.output, null, 2)}
            />
          </Field>
          <Field
            label={t("workflows.simulation.variables", { defaultValue: "Workflow Variables" })}
          >
            <WorkflowExpandableReadonlyValue
              label={t("workflows.simulation.variables", { defaultValue: "Workflow Variables" })}
              value={JSON.stringify(result.workflowVariables, null, 2)}
            />
          </Field>
          <View testID="workflow-simulation-trace">
            <Field label={t("workflows.simulation.trace", { defaultValue: "Step Trace" })}>
              <WorkflowExpandableReadonlyValue
                label={t("workflows.simulation.trace", { defaultValue: "Step Trace" })}
                value={traceText || "[]"}
                previewLines={12}
              />
            </Field>
          </View>
          <View style={styles.result} testID="workflow-simulation-limitations">
            <Text style={styles.title}>
              {t("workflows.simulation.limitationsTitle", { defaultValue: "Limitations" })}
            </Text>
            {result.limitations.map((limitation, index) => (
              <Text key={limitation} style={styles.hint}>
                {t(`workflows.simulation.limitations.${LIMITATION_KEYS[index]}`, {
                  defaultValue: limitation,
                })}
              </Text>
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    gap: theme.spacing[3],
    padding: theme.spacing[3],
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.md,
  },
  result: { gap: theme.spacing[3] },
  title: { color: theme.colors.foreground, fontSize: theme.fontSize.sm, fontWeight: "600" },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.sm },
  mockInput: { minHeight: 90, fontFamily: "monospace" },
}));
