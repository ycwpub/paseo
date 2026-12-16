import type {
  ArkConnection,
  ArkConnectionDiagnostic,
  ArkConnectionInput,
  ArkConnectionResult,
} from "@getpaseo/protocol/ark-models";

export type ArkAction = "check" | "test" | "save" | "profile";

export type ArkParseResult =
  | { success: true; data: ArkConnectionInput }
  | { success: false; issues: { path: PropertyKey[] }[] };

export interface ArkFormState<Values> {
  values: Values;
  fieldErrors: Partial<Record<string, string>>;
  error: string | null;
  diagnostic: ArkConnectionDiagnostic | null;
  busy: ArkAction | null;
  profilePath: string | null;
}

export interface ArkFormStore<Values> {
  getState: () => ArkFormState<Values>;
  subscribe: (listener: () => void) => () => void;
  change: <K extends keyof Values>(key: K, value: Values[K]) => void;
  run: (
    action: ArkAction,
    execute: (
      action: ArkAction,
      input: ArkConnectionInput,
      expectedConnection?: ArkConnection,
    ) => Promise<ArkConnectionResult>,
    saved: (result: ArkConnectionResult) => void,
    translate: (key: string) => string,
    errorKey: (error: unknown) => string,
  ) => Promise<void>;
  close: () => void;
}

function arkValidationField(path: PropertyKey[]): string {
  if (path[0] !== "models") return String(path[0]);
  return typeof path[2] === "string" ? path[2] : "endpoint";
}

export function createArkFormStore<Values extends object>(
  initialValues: Values,
  parse: (values: Values, action: ArkAction) => ArkParseResult,
  expectedConnection?: ArkConnection,
): ArkFormStore<Values> {
  let state: ArkFormState<Values> = {
    values: initialValues,
    fieldErrors: {},
    error: null,
    diagnostic: null,
    busy: null,
    profilePath: null,
  };
  let active = true;
  let revision = 0;
  let pending = false;
  const listeners = new Set<() => void>();
  const publish = (next: ArkFormState<Values>) => {
    state = next;
    listeners.forEach((listener) => listener());
  };
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    change(key, value) {
      if (!active || state.busy === "save") return;
      revision += 1;
      publish({
        ...state,
        values: { ...state.values, [key]: value } as Values,
        fieldErrors: {},
        error: null,
        diagnostic: null,
        profilePath: null,
      });
    },
    async run(action, execute, saved, translate, errorKey) {
      if (!active || pending) return;
      const parsed = parse(state.values, action);
      if (!parsed.success) {
        const fieldErrors: Partial<Record<string, string>> = {};
        for (const issue of parsed.issues) {
          const field = arkValidationField(issue.path);
          fieldErrors[field] = translate(`arkConnections.validation.${field}`);
        }
        publish({ ...state, fieldErrors });
        return;
      }
      pending = true;
      const current = ++revision;
      publish({ ...state, busy: action, error: null, diagnostic: null, fieldErrors: {} });
      try {
        const result = await execute(action, parsed.data, expectedConnection);
        if (!active || revision !== current) return;
        publish({
          ...state,
          diagnostic: result.diagnostic ?? null,
          profilePath: result.profilePath ?? state.profilePath,
        });
        if (action === "save" && result.saved) saved(result);
        else if (action === "save")
          publish({ ...state, error: translate("arkConnections.errors.notSaved") });
      } catch (error) {
        if (active && revision === current)
          publish({ ...state, error: translate(errorKey(error)) });
      } finally {
        pending = false;
        if (active) publish({ ...state, busy: null });
      }
    },
    close() {
      active = false;
      revision += 1;
      listeners.clear();
    },
  };
}
