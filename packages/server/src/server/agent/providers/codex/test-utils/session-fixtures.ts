import type {
  AgentPromptInput,
  AgentSession,
  AgentSessionConfig,
} from "../../../agent-sdk-types.js";
import { createTestLogger } from "../../../../../test-utils/test-logger.js";
import { asInternals as castInternals } from "../../../../test-utils/class-mocks.js";
import { CodexAppServerAgentSession } from "../../codex-app-server-agent.js";
import type { FakeCodexAppServer } from "./fake-app-server.js";

interface CollaborationModeRecord {
  name: string;
  mode?: string | null;
  model?: string | null;
  reasoning_effort?: string | null;
  developer_instructions?: string | null;
}

export interface CodexSessionTestAccess {
  codexUserMessageTurns(): {
    resolve(messageId: string): { index: number; turnId: string | null } | null;
    count(): number;
  };
  ensureThreadLoaded(): Promise<void>;
  handleToolApprovalRequest(params: unknown): Promise<unknown>;
  handleNotification(method: string, params: unknown): Promise<void>;
  refreshResolvedCollaborationMode(): void;
  serviceTier: "fast" | null;
  planModeEnabled: boolean;
  collaborationModes: CollaborationModeRecord[];
  config: AgentSessionConfig;
}

export interface CodexClientLike {
  request: (method: string, ...rest: unknown[]) => Promise<unknown>;
}

export type CodexTestSession = AgentSession & {
  connectionState: "disconnected" | "history-ready" | "connected";
  currentThreadId: string | null;
  savedThreadId: string | null;
  activeForegroundTurnId: string | null;
  client: CodexClientLike | null;
};

const CODEX_PROVIDER = "codex";

export function createConfig(overrides: Partial<AgentSessionConfig> = {}): AgentSessionConfig {
  return {
    provider: CODEX_PROVIDER,
    cwd: "/tmp/codex-question-test",
    modeId: "auto",
    model: "gpt-5.4",
    ...overrides,
  };
}

export function createSession(
  configOverrides: Partial<AgentSessionConfig> = {},
  options: { goalsEnabled?: boolean; autoReviewEnabled?: boolean } = {},
): CodexTestSession {
  const session = new CodexAppServerAgentSession(
    createConfig(configOverrides),
    null,
    createTestLogger(),
    () => {
      throw new Error("Test session cannot spawn Codex app-server");
    },
    {},
    false,
    options.goalsEnabled === true,
    options.autoReviewEnabled === true,
  ) as CodexTestSession;
  session.connectionState = "connected";
  session.currentThreadId = "test-thread";
  session.savedThreadId = "test-thread";
  castInternals<{ instructionSnapshot: { recordNewThread(id: string): void } }>(
    session,
  ).instructionSnapshot.recordNewThread("test-thread");
  session.activeForegroundTurnId = "test-turn";
  return session;
}

export async function startPublicSteeringSession(
  appServer: FakeCodexAppServer,
  resolveSlashCommandInvocation?: (prompt: AgentPromptInput) => Promise<{
    commandName: string;
    args?: string;
  } | null>,
): Promise<{ session: AgentSession; paseoTurnId: string }> {
  const session = new CodexAppServerAgentSession(
    createConfig({ cwd: "/workspace/project" }),
    null,
    createTestLogger(),
    async () => appServer.child,
    { resolveSlashCommandInvocation },
  );
  const started = await session.startTurn("first");
  await appServer.waitForTurnStart();
  appServer.startsTurn({ threadId: "thread-1", turnId: "native-A" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { session, paseoTurnId: started.turnId };
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

export function asInternals(session: CodexTestSession): CodexSessionTestAccess {
  const internals = castInternals<
    CodexSessionTestAccess & {
      processNotification(method: string, params: unknown): Promise<void>;
    }
  >(session);
  return new Proxy(internals, {
    get(target, property, receiver) {
      if (property === "handleNotification") {
        return target.processNotification.bind(target);
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
    set(target, property, value) {
      return Reflect.set(target, property, value, target);
    },
  });
}
