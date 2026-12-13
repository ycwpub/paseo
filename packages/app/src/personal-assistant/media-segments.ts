import { useEffect, useRef, useState } from "react";
import { usePersona, usePersonaQuery } from "./context";
import { errorMessage, queryAvailable, validateRequest } from "./rpc";
interface StoredSegment {
  segment: { sequence: number; startMs: number; endMs: number; text?: string };
  ack: { bytes: number; sha256: string };
}
export function useRecordingSegments(id: string) {
  const { client, capabilities } = usePersona();
  const first = usePersonaQuery<StoredSegment[]>("personal-media", "recordings.segments", {
    id,
    limit: 100,
    offset: 0,
  });
  const [extra, setExtra] = useState<{
    base?: StoredSegment[];
    items: StoredSegment[];
    finished: boolean;
  }>({ items: [], finished: false });
  const [failure, setFailure] = useState<{ base?: StoredSegment[]; message: string }>();
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const mounted = useRef(true);
  const latest = useRef(first.data);
  useEffect(() => {
    latest.current = first.data;
  }, [first.data]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // A refreshed first page invalidates accumulated offsets, avoiding mixed revisions.
  const continued = extra.base === first.data ? extra.items : [];
  const data = first.data ? [...first.data, ...continued] : undefined;
  const complete =
    !!first.data && (first.data.length < 100 || (extra.base === first.data && extra.finished));
  const canLoad =
    !!first.data &&
    !complete &&
    !first.loading &&
    !first.error &&
    !busy &&
    (data?.length ?? 0) <= 100000 &&
    queryAvailable("personal-media", "recordings.segments", capabilities);
  const loadNext = async () => {
    if (!canLoad || locked.current) return;
    const base = first.data!;
    const items = continued;
    locked.current = true;
    setBusy(true);
    setFailure(undefined);
    try {
      const input = validateRequest("personal-media", "query", "recordings.segments", {
        id,
        limit: 100,
        offset: base.length + items.length,
      });
      const result = await client.personaQuery("personal-media", "recordings.segments", input, {
        timeout: 15000,
      });
      if (!Array.isArray(result) || result.length > 100) throw new Error("录音片段页格式无效");
      if (mounted.current && latest.current === base)
        setExtra({
          base,
          items: [...items, ...(result as unknown as StoredSegment[])],
          finished: result.length < 100,
        });
    } catch (error) {
      if (mounted.current && latest.current === base)
        setFailure({ base, message: errorMessage(error) });
    } finally {
      locked.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  return {
    data,
    complete,
    canLoad,
    loadNext,
    loading: first.loading || busy,
    error: first.error || (failure && failure.base === first.data ? failure.message : ""),
  };
}
