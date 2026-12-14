export interface ManagementFormState<T> {
  values: T;
  errors: Partial<Record<keyof T, string>>;
  error: string | null;
  busy: boolean;
}
export function createManagementForm<T>(
  initial: T,
  validate: (values: T) => Partial<Record<keyof T, string>>,
) {
  let active = true;
  let revision = 0;
  let pending = false;
  let state: ManagementFormState<T> = { values: initial, errors: {}, error: null, busy: false };
  const listeners = new Set<() => void>();
  const publish = (next: ManagementFormState<T>) => {
    state = next;
    listeners.forEach((listener) => listener());
  };
  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    change<K extends keyof T>(key: K, value: T[K]) {
      if (!active || pending) return;
      revision += 1;
      publish({ ...state, values: { ...state.values, [key]: value }, errors: {}, error: null });
    },
    async submit(
      operation: (values: T) => Promise<void>,
      errorMessage: (error: unknown) => string,
      onSuccess?: () => void,
    ) {
      if (!active || pending) return;
      const errors = validate(state.values);
      if (Object.keys(errors).length) {
        publish({ ...state, errors });
        return;
      }
      pending = true;
      const current = ++revision;
      publish({ ...state, busy: true, errors: {}, error: null });
      try {
        await operation(state.values);
        if (active && current === revision) onSuccess?.();
      } catch (error) {
        if (active && current === revision) publish({ ...state, error: errorMessage(error) });
      } finally {
        pending = false;
        if (active && current === revision) publish({ ...state, busy: false });
      }
    },
    close() {
      active = false;
      revision += 1;
      listeners.clear();
    },
  };
}
