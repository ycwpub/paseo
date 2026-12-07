import type { AgentLaunchContext, AgentSession } from "./agent-sdk-types.js";
import { assertResumeLaunchEnvironment } from "./agent-resume-environment.js";
import { AsyncLocalStorage } from "node:async_hooks";

export type FinalizeAgentEnvironment = (env: Readonly<Record<string, string>>) => void;
const launchEnvironment = new AsyncLocalStorage<FinalizeAgentEnvironment>();

export function withAgentLaunchEnvironment<T>(context: AgentLaunchContext, operation: () => T): T {
  return context.finalizeEnv ? launchEnvironment.run(context.finalizeEnv, operation) : operation();
}

/** Pi/OMP runtimes provide their complete env at this intended JSONL launch seam, including injected transports. */
export function finalizeJsonlLaunchEnvironment(env: Record<string, string> | undefined): void {
  const finalize = launchEnvironment.getStore();
  if (!finalize) return;
  if (!env) throw new Error("Provider did not expose its final launch environment");
  finalize({ ...env });
}

/** Keep the actual returned session object, and carry its launch contract into later calls. */
export function bindAgentLaunchEnvironment(
  session: AgentSession,
  context: AgentLaunchContext,
): AgentSession {
  const startTurn = session.startTurn.bind(session);
  session.startTurn = (...args) => withAgentLaunchEnvironment(context, () => startTurn(...args));
  const run = session.run.bind(session);
  session.run = (...args) => withAgentLaunchEnvironment(context, () => run(...args));
  const setMode = session.setMode.bind(session);
  session.setMode = (...args) => withAgentLaunchEnvironment(context, () => setMode(...args));
  const setModel = session.setModel?.bind(session);
  if (setModel)
    session.setModel = (...args) => withAgentLaunchEnvironment(context, () => setModel(...args));
  const setThinkingOption = session.setThinkingOption?.bind(session);
  if (setThinkingOption)
    session.setThinkingOption = (...args) =>
      withAgentLaunchEnvironment(context, () => setThinkingOption(...args));
  const setFeature = session.setFeature?.bind(session);
  if (setFeature)
    session.setFeature = (...args) =>
      withAgentLaunchEnvironment(context, () => setFeature(...args));
  return session;
}

/** Install before invoking the provider. Providers call this after their final env overlays. */
export function captureAgentLaunchEnvironment(
  context: AgentLaunchContext,
  recovery?: { original: Record<string, string> | undefined; requested?: Record<string, string> },
) {
  let captured: Record<string, string> | undefined;
  let observer: ((env: Record<string, string>) => void) | undefined;
  context.finalizeEnv = (env) => {
    if (recovery) assertResumeLaunchEnvironment(recovery.original, env, recovery.requested);
    captured = { ...env };
    observer?.(captured);
  };
  return {
    observe(listener: (env: Record<string, string>) => void): void {
      observer = listener;
      if (captured) listener(captured);
    },
    get(): Record<string, string> | undefined {
      return captured;
    },
    require(): Record<string, string> {
      if (!captured) throw new Error("Provider did not expose its final launch environment");
      return captured;
    },
  };
}

export function finalizeAgentEnvironment(
  context: Pick<AgentLaunchContext, "finalizeEnv"> | undefined,
  env: Record<string, string>,
): Record<string, string> {
  context?.finalizeEnv?.({ ...env });
  return env;
}
