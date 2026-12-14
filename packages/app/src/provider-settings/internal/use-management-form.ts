import { useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { createManagementForm } from "./management-form";
import { ArkOperationContext } from "./model-management-state";

export function useManagementForm<T>(
  initial: T,
  validate: (values: T) => Partial<Record<keyof T, string>>,
) {
  const [form] = useState(() => createManagementForm(initial, validate));
  const changeOperation = useContext(ArkOperationContext)?.change;
  const submit = useCallback(
    async (...args: Parameters<typeof form.submit>) => {
      changeOperation?.(1);
      try {
        await form.submit(...args);
      } finally {
        changeOperation?.(-1);
      }
    },
    [changeOperation, form],
  );
  const scopedForm = useMemo(() => ({ ...form, submit }), [form, submit]);
  const state = useSyncExternalStore(form.subscribe, form.getState, form.getState);
  useEffect(() => () => form.close(), [form]);
  return { form: scopedForm, state };
}
