import type { Envelope, Source } from "../../shared/router.js";
import type { RouterService } from "./service.js";

export interface RouterSourceDriverContext {
  source: Source;
  checkpoint?: string;
  signal: AbortSignal;
  emit(event: Envelope): Promise<unknown>;
  heartbeat(checkpoint?: string): Promise<void>;
}
export type RouterSourceDriver =
  | {
      kind: "poll";
      intervalMs: number;
      poll(
        context: RouterSourceDriverContext,
      ): Promise<{ events: Envelope[]; checkpoint?: string }>;
    }
  | {
      kind: "stream" | "worker";
      start(context: RouterSourceDriverContext): Promise<void | (() => void)>;
    };

/** Connectors remain native in-process adapters, not a second Agent runtime. */
export function registerRouterSourceDriver(
  service: RouterService,
  sourceId: string,
  driver: RouterSourceDriver,
): () => void {
  let closed = false,
    starting = false;
  let fingerprint: string | undefined;
  let controller: AbortController | undefined,
    cleanup: (() => void) | undefined,
    timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    controller?.abort();
    controller = undefined;
    cleanup?.();
    cleanup = undefined;
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  const reconcile = async () => {
    if (closed || starting) return;
    starting = true;
    try {
      const source = await service.privateSource(sourceId);
      if (closed) return;
      if (!source.enabled) {
        stop();
        return;
      }
      if (source.kind !== driver.kind) throw new Error("SOURCE_KIND_MISMATCH");
      const nextFingerprint = JSON.stringify([
        source.kind,
        source.config,
        source.secrets,
        source.secretRefs,
      ]);
      if (controller && fingerprint === nextFingerprint) return;
      if (controller) stop();
      fingerprint = nextFingerprint;
      const lifetime = new AbortController();
      controller = lifetime;
      const context: RouterSourceDriverContext = {
        source,
        checkpoint: source.checkpoint,
        signal: lifetime.signal,
        emit: (event) =>
          lifetime.signal.aborted
            ? Promise.reject(new Error("SOURCE_DRIVER_STOPPED"))
            : service.acceptDriverEvent(sourceId, event),
        heartbeat: (checkpoint) =>
          lifetime.signal.aborted ? Promise.resolve() : service.heartbeat(sourceId, checkpoint),
      };
      if (driver.kind === "poll") {
        const poll = async () => {
          if (lifetime.signal.aborted || closed) return;
          try {
            const batch = await driver.poll(context);
            for (const event of batch.events) await context.emit(event);
            if (!lifetime.signal.aborted) {
              await context.heartbeat(batch.checkpoint);
              context.checkpoint = batch.checkpoint ?? context.checkpoint;
            }
          } catch (error) {
            if (!lifetime.signal.aborted)
              await service.heartbeat(
                sourceId,
                undefined,
                error instanceof Error ? error.message : "轮询失败",
              );
          }
          if (!lifetime.signal.aborted && !closed) {
            timer = setTimeout(
              () => {
                void poll();
              },
              Math.max(1000, driver.intervalMs),
            );
          }
        };
        void poll();
      } else {
        const release = await driver.start(context);
        if (lifetime.signal.aborted || closed) {
          if (typeof release === "function") release();
        } else {
          cleanup = release || undefined;
          await context.heartbeat();
        }
      }
    } catch (error) {
      stop();
      if (!closed)
        await service
          .heartbeat(sourceId, undefined, error instanceof Error ? error.message : "驱动启动失败")
          .catch(() => {});
    } finally {
      starting = false;
    }
  };
  const unsubscribe = service.subscribe(() => {
    void service
      .privateSource(sourceId)
      .then((source) => {
        if (!source.enabled) stop();
        else void reconcile();
        return undefined;
      })
      .catch(() => stop());
  });
  const dispose = () => {
    closed = true;
    unsubscribe();
    stop();
    release();
  };
  const release = service.onClose(dispose);
  void reconcile();
  return dispose;
}
