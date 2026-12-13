/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Schema fields bind local drafts to non-memoized controls. */
import { useState } from "react";
import type { z } from "zod";
import type { PersonaModule } from "@getpaseo/protocol/persona-rpc";
import { usePersonaAction } from "./context";
import { Button, Choices, Feedback, Input } from "./ui";

export interface FormField {
  key: string;
  label: string;
  kind?: "number" | "boolean" | "list" | "text";
  choices?: readonly (readonly [string, string])[];
  optional?: boolean;
  multiline?: boolean;
}
export function OperationForm({
  module,
  operation,
  title,
  schema,
  fields,
  initial = {},
  fixed = {},
  onSuccess,
}: {
  module: PersonaModule;
  operation: string;
  title: string;
  schema: z.ZodType;
  fields: readonly FormField[];
  initial?: Record<string, string>;
  fixed?: object;
  onSuccess?: (value: unknown) => void;
}) {
  const action = usePersonaAction(module);
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState("");
  const input: Record<string, unknown> = { ...fixed };
  for (const field of fields) {
    const value = draft[field.key] ?? "";
    if (field.optional && !value.trim()) continue;
    if (field.kind === "number") input[field.key] = value.trim() ? Number(value) : NaN;
    else if (field.kind === "boolean") input[field.key] = value === "true";
    else if (field.kind === "list")
      input[field.key] = value
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);
    else input[field.key] = value;
  }
  const parsed = schema.safeParse(input);
  return (
    <>
      {fields.map((field) =>
        field.choices || field.kind === "boolean" ? (
          <Choices
            key={field.key}
            label={field.label}
            value={draft[field.key] ?? ""}
            values={
              field.choices ?? [
                ["false", "关闭"],
                ["true", "开启"],
              ]
            }
            onChange={(value) => setDraft((d) => ({ ...d, [field.key]: value }))}
          />
        ) : (
          <Input
            key={field.key}
            label={field.label}
            value={draft[field.key] ?? ""}
            multiline={field.multiline}
            onChange={(value) => setDraft((d) => ({ ...d, [field.key]: value }))}
          />
        ),
      )}
      <Button
        disabled={!parsed.success || !action.available(operation)}
        onPress={() => {
          setError("");
          if (!parsed.success) {
            setError(
              parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
            );
            return;
          }
          void action.act(operation, parsed.data as object, onSuccess);
        }}
      >
        {title}
      </Button>
      <Feedback {...action} error={error || action.error} />
    </>
  );
}
