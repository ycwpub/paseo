import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { PersonaModule, PersonaJson } from "@getpaseo/protocol/persona-rpc";
import {
  errorMessage,
  intentFingerprint,
  operationAvailable,
  queryAvailable,
  requestKey,
  validateRequest,
  type Capabilities,
  type PersonaTransport,
} from "./rpc";

interface PersonaContextValue {
  client: PersonaTransport;
  capabilities: Capabilities;
  revision: number;
  refresh(): void;
  openAgent(id: string): void;
  serverId?: string;
}
const PersonaContext = createContext<PersonaContextValue | null>(null);
export function PersonaProvider({
  client,
  capabilities,
  openAgent,
  children,
  serverId,
}: {
  client: PersonaTransport;
  capabilities: Capabilities;
  openAgent(id: string): void;
  children: ReactNode;
  serverId?: string;
}) {
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((n) => n + 1), []);
  const value = useMemo(
    () => ({ client, capabilities, openAgent, revision, refresh, serverId }),
    [client, capabilities, openAgent, revision, refresh, serverId],
  );
  return <PersonaContext.Provider value={value}>{children}</PersonaContext.Provider>;
}
export function usePersona() {
  const context = useContext(PersonaContext);
  if (!context) throw new Error("Persona host context is missing");
  return context;
}
export function usePersonaQuery<T>(
  module: PersonaModule,
  operation: string,
  input: object = {},
  enabled = true,
) {
  const { client, revision, capabilities } = usePersona();
  enabled = enabled && queryAvailable(module, operation, capabilities);
  const serialized = JSON.stringify(input);
  const key = `${module}/${operation}/${serialized}/${enabled}`;
  const [state, setState] = useState<{
    key: string;
    data?: T;
    error: string;
    loading: boolean;
  }>({ key, error: "", loading: enabled });
  useEffect(() => {
    let active = true;
    // Keep the same entity mounted while revalidating so edits survive a refresh.
    setState((previous) => ({
      key,
      data: previous.key === key ? previous.data : undefined,
      error: "",
      loading: enabled,
    }));
    if (enabled) {
      Promise.resolve()
        .then(() =>
          client.personaQuery(
            module,
            operation,
            validateRequest(module, "query", operation, JSON.parse(serialized)),
            { timeout: 15000 },
          ),
        )
        .then((data) => {
          if (active) setState({ key, data: data as T, error: "", loading: false });
          return undefined;
        })
        .catch((error) => {
          if (active)
            setState((previous) => ({
              ...previous,
              key,
              error: errorMessage(error),
              loading: false,
            }));
        });
    }
    return () => {
      active = false;
    };
  }, [client, module, operation, serialized, enabled, revision, key]);
  const { data, error, loading } = state;
  return state.key === key
    ? { data, error, loading }
    : { error: "", loading: enabled, data: undefined };
}
export function usePersonaAction(module: PersonaModule) {
  const { client, capabilities, refresh } = usePersona();
  const locked = useRef(false);
  const mounted = useRef(true);
  const retry = useRef(new Map<string, { id: string; request: PersonaJson }>());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function act<T = unknown>(
    operation: string,
    input: object,
    onSuccess?: (result: T, submitted: PersonaJson) => void,
  ) {
    if (locked.current) return false;
    locked.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (!operationAvailable(module, operation, capabilities))
        throw new Error("当前主机未安装此能力，未执行操作");
      const request = validateRequest(module, "mutate", operation, input);
      const fingerprint = intentFingerprint(operation, request);
      const attempt = retry.current.get(fingerprint) ?? {
        id: requestKey(),
        request,
      };
      retry.current.set(fingerprint, attempt);
      const result = await client.personaMutate(module, operation, attempt.request, {
        requestId: attempt.id,
        timeout: 20000,
      });
      retry.current.delete(fingerprint);
      refresh();
      if (mounted.current) {
        onSuccess?.(result as T, attempt.request);
        setNotice("主机已返回操作结果；已请求刷新数据。外部执行与交付状态请查看记录。");
      }
      return true;
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
      return false;
    } finally {
      locked.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return {
    act,
    busy,
    error,
    notice,
    available: (operation: string) => !busy && operationAvailable(module, operation, capabilities),
  };
}
