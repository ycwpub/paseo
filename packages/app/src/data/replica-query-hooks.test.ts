import { describe, expect, it, vi } from "vitest";
import { skipToken, type UseQueryOptions } from "@tanstack/react-query";
import { useAuthoritativeReplicaQueries, useReplicaQueries, useReplicaQuery } from "./query";

const captured = vi.hoisted(() => ({ queries: [] as UseQueryOptions[] }));
vi.mock("@tanstack/react-query", async (original) => {
  const actual = await original<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQuery: (options: UseQueryOptions) => {
      captured.queries = [options];
      return { data: undefined };
    },
    useQueries: ({ queries }: { queries: UseQueryOptions[] }) => {
      captured.queries = queries;
      return queries.map(() => ({ data: undefined }));
    },
  };
});

describe("public replica query policies", () => {
  it("uses the same private factory for single and bulk queries", () => {
    const input = { queryKey: ["agents"], pushEvent: "agents_changed", meta: { caller: "test" } };
    useReplicaQuery(input);
    const single = captured.queries[0];
    expect(useReplicaQueries([input])).toHaveLength(1);
    expect(captured.queries[0]).toEqual(single);
    expect(single).toMatchObject({
      gcTime: Infinity,
      queryFn: skipToken,
      refetchOnMount: false,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
      staleTime: Infinity,
      meta: { caller: "test", serverDataPolicy: { class: "replica", pushEvent: "agents_changed" } },
    });
  });

  it("retains query functions and applies only the authoritative refetch overrides", () => {
    const queryFn = async () => 3;
    const inputs = [{ queryKey: ["agents"], pushEvent: "agents_changed", queryFn }];
    useReplicaQueries(inputs);
    const ordinary = captured.queries[0];
    useAuthoritativeReplicaQueries(inputs);
    expect(captured.queries[0]).toEqual({
      ...ordinary,
      refetchOnMount: "always",
      refetchOnReconnect: "always",
      staleTime: 0,
    });
    expect(captured.queries[0]?.queryFn).toBe(queryFn);
    expect(useReplicaQueries([])).toEqual([]);
    expect(useAuthoritativeReplicaQueries([])).toEqual([]);
  });
});
