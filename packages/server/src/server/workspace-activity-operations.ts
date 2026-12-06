import { AsyncLocalStorage } from "node:async_hooks";
import type { DaemonTerminalManager } from "../terminal/worker-terminal-manager.js";

export type WorkspaceActivityRunner = <T>(workspaceId: string, run: () => Promise<T>) => Promise<T>;

/**
 * Automatic archive yields to user activity. Holds are registered before any await, including
 * pending creates. Late activity cancels archive and waits for record recovery before running.
 * The caller keeps the shared checkout lock across autoArchive and recovery.
 */
export class WorkspaceActivityOperations {
  private readonly pending = new Map<string, number>();
  private readonly archives = new Map<
    string,
    { controller: AbortController; done: Promise<void> }
  >();
  private readonly context = new AsyncLocalStorage<ReadonlyMap<string, { active: boolean }>>();

  async run<T>(workspaceId: string, run: () => Promise<T>): Promise<T> {
    if (this.context.getStore()?.get(workspaceId)?.active) return run();
    this.pending.set(workspaceId, (this.pending.get(workspaceId) ?? 0) + 1);
    const archive = this.archives.get(workspaceId);
    archive?.controller.abort();
    try {
      await archive?.done;
      return await this.withContext(workspaceId, run);
    } finally {
      const count = (this.pending.get(workspaceId) ?? 1) - 1;
      if (count === 0) this.pending.delete(workspaceId);
      else this.pending.set(workspaceId, count);
    }
  }

  async autoArchive<T>(
    workspaceId: string,
    run: (signal: AbortSignal) => Promise<T>,
    recover: () => Promise<void>,
  ): Promise<T | undefined> {
    if (this.pending.has(workspaceId) || this.archives.has(workspaceId)) return undefined;
    let release!: () => void;
    let reject!: (error: unknown) => void;
    const controller = new AbortController();
    const entry = {
      controller,
      done: new Promise<void>((resolve, fail) => {
        release = resolve;
        reject = fail;
      }),
    };
    void entry.done.catch(() => {});
    this.archives.set(workspaceId, entry);
    let value: T | undefined;
    let failure: { error: unknown } | undefined;
    try {
      value = await run(controller.signal);
    } catch (error) {
      failure = { error };
    }
    try {
      if (controller.signal.aborted) await this.withContext(workspaceId, recover);
    } catch (error) {
      reject(error);
      failure = { error };
    } finally {
      this.archives.delete(workspaceId);
      release();
    }
    if (failure) throw failure.error;
    return value;
  }

  private async withContext<T>(workspaceId: string, run: () => Promise<T>): Promise<T> {
    const token = { active: true };
    const context = new Map(this.context.getStore());
    context.set(workspaceId, token);
    try {
      return await this.context.run(context, run);
    } finally {
      // Detached background callbacks must reacquire protection after their parent finishes.
      token.active = false;
    }
  }
}

export function installWorkspaceTerminalActivity(
  manager: DaemonTerminalManager,
  run: WorkspaceActivityRunner,
): void {
  const createTerminal = manager.createTerminal.bind(manager);
  manager.createTerminal = (options) => run(options.workspaceId, () => createTerminal(options));
}
