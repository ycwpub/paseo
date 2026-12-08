import {
  useQueries,
  type QueryKey,
  type UseQueryOptions,
  type UseQueryResult,
} from "@tanstack/react-query";

type ReplicaQueryInput<TQueryFnData, TError, TData, TQueryKey extends QueryKey> = Omit<
  UseQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
  | "gcTime"
  | "initialData"
  | "refetchOnMount"
  | "refetchOnReconnect"
  | "refetchOnWindowFocus"
  | "staleTime"
> & {
  pushEvent: string;
};

type ReplicaFactory = <
  TQueryFnData,
  TError = Error,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  input: ReplicaQueryInput<TQueryFnData, TError, TData, TQueryKey>,
) => UseQueryOptions<TQueryFnData, TError, TData, TQueryKey>;

let hooks:
  | Readonly<{
      ordinary: <TData>(
        inputs: ReplicaQueryInput<TData, Error, TData, QueryKey>[],
      ) => UseQueryResult<TData, Error>[];
      authoritative: <TData>(
        inputs: ReplicaQueryInput<TData, Error, TData, QueryKey>[],
      ) => UseQueryResult<TData, Error>[];
    }>
  | undefined;

export function initializeReplicaQueryHooks(replicaQueryOptions: ReplicaFactory): void {
  if (hooks) throw new Error("Replica query hooks have already been initialized.");
  hooks = Object.freeze({
    ordinary: function useOrdinaryReplicaQueries<TData>(
      inputs: ReplicaQueryInput<TData, Error, TData, QueryKey>[],
    ) {
      return useQueries({ queries: inputs.map((input) => replicaQueryOptions(input)) });
    },
    authoritative: function useAuthoritativeBulkReplicaQueries<TData>(
      inputs: ReplicaQueryInput<TData, Error, TData, QueryKey>[],
    ) {
      return useQueries({
        queries: inputs.map((input) => ({
          ...replicaQueryOptions(input),
          refetchOnMount: "always",
          refetchOnReconnect: "always",
          staleTime: 0,
        })),
      });
    },
  });
}

export function useReplicaQueries<TData>(
  inputs: ReplicaQueryInput<TData, Error, TData, QueryKey>[],
): UseQueryResult<TData, Error>[] {
  if (!hooks) throw new Error("Replica query hooks have not been initialized.");
  return hooks.ordinary(inputs);
}

export function useAuthoritativeReplicaQueries<TData>(
  inputs: ReplicaQueryInput<TData, Error, TData, QueryKey>[],
): UseQueryResult<TData, Error>[] {
  if (!hooks) throw new Error("Replica query hooks have not been initialized.");
  return hooks.authoritative(inputs);
}
