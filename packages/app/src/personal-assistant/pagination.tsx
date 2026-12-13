/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Cursor navigation handlers. */
import { Button, Row } from "./ui";
import { useState } from "react";
import type { PersonaModule } from "@getpaseo/protocol/persona-rpc";
import { usePersonaQuery } from "./context";
export function CursorControls<T>({
  label,
  cursor,
  next,
  loading,
  error,
  setCursor,
}: {
  label: string;
  cursor?: T;
  next?: T | null;
  loading?: boolean;
  error?: string;
  setCursor(v: T | undefined): void;
}) {
  return (
    <Row>
      <Button disabled={!next || loading || !!error} onPress={() => setCursor(next!)}>
        下一页{label}
      </Button>
      <Button disabled={!cursor || loading} onPress={() => setCursor(undefined)}>
        {label}首页
      </Button>
    </Row>
  );
}
export function useOffsetList<T>(
  module: PersonaModule,
  operation: string,
  label: string,
  input: { limit?: number; [key: string]: unknown } = {},
  limit = input.limit ?? 30,
) {
  const [offset, setOffset] = useState(0);
  const query = usePersonaQuery<T[]>(module, operation, { ...input, limit, offset });
  return {
    ...query,
    navigation: (
      <Row>
        <Button
          disabled={
            query.loading ||
            !!query.error ||
            query.data?.length !== limit ||
            offset + limit > 100000
          }
          onPress={() => setOffset((v) => v + limit)}
        >
          下一页{label}
        </Button>
        <Button
          disabled={offset === 0 || query.loading}
          onPress={() => setOffset((v) => Math.max(0, v - limit))}
        >
          上一页{label}
        </Button>
        <Button disabled={offset === 0 || query.loading} onPress={() => setOffset(0)}>
          {label}首页
        </Button>
      </Row>
    ),
  };
}
