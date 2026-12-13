import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import {
  isPersonaOperation,
  PERSONA_OPERATIONS,
  type PersonaRequest,
  type PersonaResponse,
  type PersonaJson,
} from "@getpaseo/protocol/persona-rpc";
import type { DaemonDatabase, SchemaModule } from "../database/index.js";
import {
  PersonalTaskStore,
  PersonalTaskService,
  personalTaskSchema,
  type PersonalTaskExecutionAdapter,
} from "../personal-tasks/index.js";
import { PersonalTaskControlSchema, type PersonalTodo } from "@getpaseo/protocol/personal-tasks";
import {
  PersonalInboxService,
  type PersonalInboxOptions,
  type InboxFollowupAdapter,
} from "../personal-inbox/service.js";
import type { InboxClassifier } from "../personal-inbox/classification.js";
import { personalInboxSchema } from "../personal-inbox/schema.js";
import {
  KnowledgeArchiveService,
  knowledgeArchiveSchema,
  createKnowledgeArchiveApi,
  KnowledgeArchiveImporter,
  runArchiveLoop,
  createArchiveContextResolver,
  createAcceptanceLearningTrigger,
  type ArchiveLearningOptions,
  type ArchiveLoopPort,
  type ArchiveContextResolver,
  type AcceptanceLearningTrigger,
  type AcceptedTaskResolver,
} from "../knowledge-archive/index.js";
import type { ArchiveAccess } from "@getpaseo/protocol/knowledge-archive";
import {
  PersonalDomains,
  personalDomainSchemas,
  type AuthoritySource,
  type CodexGoalTransport,
} from "../personal-domains/index.js";
import {
  DeviceToolsService,
  deviceToolsSchema,
  deviceToolResultOutboxSchema,
} from "../device-tools/index.js";
import { connectorRuntimeSchema } from "../connector-runtime/schema.js";
import { createConnectorInbox } from "../connector-runtime/guarded-inbox.js";
import {
  ConfiguredConnectorRegistry,
  type ConnectorFactories,
} from "../connector-runtime/configured-sources.js";
import { BrowserCaptureService } from "../connector-runtime/browser-http.js";
import { createConnectorApi } from "../connector-runtime/api.js";
import {
  PersonalMediaStore,
  PersonalMediaApi,
  RecordingService,
  ReviewService,
  UrgentCallService,
  SubscriptionService,
  personalMediaSchema,
} from "../personal-media/index.js";
import {
  PersonalExperienceService,
  personalExperienceSchema,
  AvatarPackService,
  ExperienceActionService,
  AssistantShareService,
  type AvatarPackOptions,
  type ExperienceActionPorts,
  type AssistantSharePorts,
} from "../personal-experience/index.js";
import {
  ExecutionMesh,
  ExecutionMeshSchemaModule,
  PackageNodeCoordinator,
  createPackageNodeCoordinator,
} from "../execution-mesh/index.js";
import {
  ExtensionCompatibilityService,
  ExtensionMarket,
  ExtensionSchemaModule,
  BrowserCompatibilityService,
  BrowserSchemaModule,
  type HostMethod,
} from "../extension-compatibility/index.js";
import type { DaemonPermission } from "../authorization/index.js";
import type { DeviceToolsAuthority } from "../device-tools/service.js";
import {
  MailSendService,
  type MailSendConnection,
  type MailSendRequest,
} from "../connector-runtime/mail-send.js";
import { MailSendRequestSchema } from "@getpaseo/protocol/connector-runtime";
import type { TaskReminder } from "../personal-tasks/task-store.js";
import type { DomainPrincipal } from "../personal-domains/index.js";
import { RuntimeBridge, type RuntimeAdapter } from "../execution-mesh/runtime.js";
import { LeaseRuntimeCoordinator } from "../execution-mesh/coordinator.js";
import {
  MeshHistoryQuerySchema,
  MeshMutationSchema,
  MeshReservationRequestSchema,
} from "@getpaseo/protocol/execution-mesh";
import type { ReviewPorts } from "../personal-media/reviews.js";
import type { SubscriptionPorts } from "../personal-media/subscriptions.js";
import type { PersonalMediaApiOptions } from "../personal-media/api.js";
import { verifyInstalledExtension, type TrustedExtensionPorts } from "./extension-effects.js";
import { NativeAdmission, nativeAdmissionSchema } from "./native-admission.js";
import type { NativeHostTool } from "@getpaseo/protocol/persona-rpc";
import type { UrgentCallPorts } from "../personal-media/urgent-calls.js";
import { importPersonaManifest, validatePersonaView } from "../extension-compatibility/persona.js";
import { planPersonaInstallation } from "../extension-compatibility/installation-plan.js";
import { PasswordPakeBroker } from "../execution-mesh/password-pake.js";
import { MeshContinuation } from "../execution-mesh/continuation.js";
import { preparePersonaSdk } from "./sdk-package.js";
import { originalActionSchema } from "./action-effects.js";
import { meshHostSchema, type EnrolledMeshReceiver } from "./mesh-host.js";
import { callHostSchema, type NativeSessionCalls } from "./call-host.js";
import {
  PersonaMeshElectionSchema,
  PersonaMeshPeerSchema,
  PersonaMeshPathSchema,
} from "@getpaseo/protocol/persona-rpc";

export interface PersonaAuthority {
  principalId: string;
  sourceKey?: object;
  allows(permission: DaemonPermission): boolean;
}
export class PersonaRpcError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
export function unavailable(adapter: string): never {
  throw new PersonaRpcError("UNAVAILABLE", `${adapter} is not installed`);
}
const linksSchema: SchemaModule = {
  name: "persona_parity",
  migrations: [
    {
      up(sql) {
        sql.exec(
          "CREATE TABLE persona_inbox_todos (owner TEXT NOT NULL, scope TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL, todo TEXT NOT NULL, backlink TEXT NOT NULL, PRIMARY KEY(owner,scope,key))",
        );
      },
    },
    {
      up(sql) {
        sql.exec(
          "CREATE TABLE persona_host_effects (owner TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY(owner,kind,key))",
        );
      },
    },
    {
      up(sql) {
        sql.exec(
          "CREATE TABLE persona_experience_settings (owner TEXT PRIMARY KEY, revision INTEGER NOT NULL, avatar TEXT NOT NULL)",
        );
      },
    },
  ],
};
export const personaParitySchemas: SchemaModule[] = [
  personalTaskSchema,
  personalInboxSchema,
  knowledgeArchiveSchema,
  ...personalDomainSchemas,
  deviceToolsSchema,
  deviceToolResultOutboxSchema,
  connectorRuntimeSchema,
  personalMediaSchema,
  personalExperienceSchema,
  ExecutionMeshSchemaModule,
  ExtensionSchemaModule,
  BrowserSchemaModule,
  linksSchema,
  nativeAdmissionSchema,
  originalActionSchema,
  meshHostSchema,
  callHostSchema,
];
export interface PersonaRuntimeOptions {
  database: DaemonDatabase;
  root: string;
  execution?: (authority: PersonaAuthority) => PersonaTaskExecutionAdapter;
  controlAgent?: (authority: PersonaAuthority, agentId: string) => Promise<void>;
  learning?: ArchiveLearningOptions;
  connectorFactories?: ConnectorFactories;
  connectorAuthorize?: (owner: string) => boolean;
  inboxDelivery?: PersonalInboxOptions["deliveryAdapter"];
  inboxClassifier?: InboxClassifier;
  inboxFollowup?: InboxFollowupAdapter;
  mailSend?: MailSendConnection;
  resolveMailSend?: (account: string) => MailSendConnection | undefined;
  mailApprove?: (input: MailSendRequest) => boolean | Promise<boolean>;
  native?: DeviceToolsAuthority;
  nativeAgent?: (input: {
    ownerId: string;
    agentId: string;
    permissionId: string;
    tool: NativeHostTool;
  }) => boolean;
  health?: (authority: PersonaAuthority) => { grantId: string; manage: boolean } | null;
  assistant?: (
    authority: PersonaAuthority,
    operation: "send" | "pendingPermissions" | "respondToPermission",
    input: Input,
  ) => Promise<unknown>;
  meshRuntime?: (authority: PersonaAuthority) => {
    adapters: Record<string, RuntimeAdapter>;
    nodes: Record<string, string>;
  };
  residentRuntime?: (authority: PersonaAuthority) => Record<string, RuntimeAdapter>;
  domainAuthority?: AuthoritySource;
  domainCodexSync?: CodexGoalTransport;
  archiveAcceptanceResolver?: AcceptedTaskResolver;
  deliverReminders?: (reminders: TaskReminder[]) => void | Promise<void>;
  supervise?: (authority: PersonaAuthority) => Promise<unknown>;
  nativeHistory?: (authority: PersonaAuthority) => Record<string, RuntimeAdapter>;
  passwordPake?: Omit<ConstructorParameters<typeof PasswordPakeBroker>[0], "database">;
  meshContinuation?: (authority: PersonaAuthority, input: Input) => MeshContinuation;
  meshHost?: EnrolledMeshReceiver;
  extension?: TrustedExtensionPorts;
  extensionHostMethods?: Record<string, HostMethod>;
  reviews?: Partial<ReviewPorts>;
  subscriptions?: SubscriptionPorts;
  transcription?: PersonalMediaApiOptions["transcription"];
  minutes?: PersonalMediaApiOptions["minutes"];
  reconciliation?: PersonalMediaApiOptions["reconciliation"];
  calls?: UrgentCallPorts;
  callHost?: NativeSessionCalls;
  reviewOrigin?: string;
  avatarPacks?: AvatarPackOptions;
  experienceActions?: ExperienceActionPorts;
  assistantShares?: AssistantSharePorts & {
    prepare?(ownerId: string, conversationId: string): Promise<unknown>;
  };
  connectorApproveAction?: ConstructorParameters<
    typeof ConfiguredConnectorRegistry
  >[0]["approveAction"];
  onError?: (error: unknown) => void;
}
export interface PersonaTaskExecutionAdapter extends PersonalTaskExecutionAdapter {
  admit?(todo: PersonalTodo): void | Promise<void>;
}
type Input = Record<string, unknown>;
type Handler = (input: Input) => unknown;
// All names in these bindings are literals at the call site, never a wire-supplied method.
function bind<T extends object>(service: T, names: readonly (keyof T)[]): Record<string, Handler> {
  return Object.fromEntries(
    names.map((name) => [
      name,
      (input: Input) => {
        const method = service[name] as (input: unknown) => unknown;
        return method.call(service, input);
      },
    ]),
  );
}
const id = (input: Input, key = "id") => z.string().min(1).max(256).parse(input[key]);
function errorCode(error: unknown): string {
  if (error instanceof PersonaRpcError) return error.code;
  if (error instanceof z.ZodError) return "INVALID_INPUT";
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
  )
    return error.code;
  return "OPERATION_FAILED";
}

export class PersonaParityRuntime {
  readonly tasks: PersonalTaskStore;
  readonly inbox: PersonalInboxService;
  readonly archive: KnowledgeArchiveService;
  readonly archiveContext: ArchiveContextResolver;
  readonly acceptanceLearning?: AcceptanceLearningTrigger;
  readonly domains: PersonalDomains;
  readonly media: PersonalMediaApi;
  readonly experience: PersonalExperienceService;
  readonly avatars?: AvatarPackService;
  readonly experienceActions?: ExperienceActionService;
  readonly assistantShares?: AssistantShareService;
  readonly mesh: ExecutionMesh;
  readonly passwordPake?: PasswordPakeBroker;
  private readonly continuations = new Map<
    string,
    { ownerId: string; peer: MeshContinuation; authority: PersonaAuthority }
  >();
  readonly packageCoordinator: PackageNodeCoordinator;
  readonly extensions: ExtensionCompatibilityService;
  readonly market: ExtensionMarket;
  readonly browser: BrowserCompatibilityService;
  readonly sources: ConfiguredConnectorRegistry;
  readonly captures: BrowserCaptureService;
  readonly devices: DeviceToolsService;
  readonly nativeAdmission: NativeAdmission;
  readonly mailSender?: MailSendService;
  private readonly authorities = new Map<string, PersonaAuthority>();
  private readonly authoritySources = new Map<string, Map<object | string, PersonaAuthority>>();
  private readonly extensionRuns = new Map<string, string>();
  private sweepTimer?: ReturnType<typeof setInterval>;
  private closed = false;
  constructor(readonly options: PersonaRuntimeOptions) {
    const database = options.database;
    this.nativeAdmission = new NativeAdmission(
      database,
      (i) =>
        options.nativeAgent?.(i) ??
        Boolean(
          options.native?.allowsAgent(i as Parameters<DeviceToolsAuthority["allowsAgent"]>[0]),
        ),
    );
    this.tasks = new PersonalTaskStore(database);
    this.devices = new DeviceToolsService({
      database,
      clock: Date.now,
      authority: {
        resolve: (p) => {
          if (p.startsWith("device:")) return this.nativeAdmission.resolve(p);
          if (options.native) return options.native.resolve(p);
          return this.authorities.has(p) ? { ownerId: p } : null;
        },
        allowsScope: (i) =>
          !this.closed &&
          (i.principal.startsWith("device:")
            ? Boolean(this.nativeAdmission.resolve(i.principal)) &&
              ["device-tools:execute", "device-tools:result"].includes(i.scope)
            : Boolean(this.authorities.get(i.principal)?.allows("daemon.read")) &&
              (options.native
                ? options.native.allowsScope(i)
                : i.scope === "device-tools:request" ||
                  (i.scope === "device-tools:manage" &&
                    Boolean(this.authorities.get(i.principal)?.allows("daemon.manage"))))),
        allowsAgent: (i) => !this.closed && Boolean(options.native?.allowsAgent(i)),
      },
    });
    const inboxOptions: PersonalInboxOptions = {
      database,
      now: Date.now,
      deliveryAdapter: options.inboxDelivery,
      classifier: options.inboxClassifier,
      followupAdapter: options.inboxFollowup,
      todoAdapter: {
        ensureTodo: async (input) => {
          const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
          return database.write((sql) => {
            const old = sql.get<{ todo: string; fingerprint: string }>(
              "SELECT todo,fingerprint FROM persona_inbox_todos WHERE owner=? AND scope=? AND key=?",
              input.ownerId,
              input.scopeId,
              input.idempotencyKey,
            );
            if (old) {
              if (old.fingerprint !== fingerprint)
                throw new PersonaRpcError("CONFLICT", "Todo backlink changed");
              return { todoId: old.todo };
            }
            const todo = this.tasks.createTodo({
              ownerId: input.ownerId,
              title: input.title,
              description: `Inbox: ${input.sourceUrl}\n${input.key}`,
            });
            sql.run(
              "INSERT INTO persona_inbox_todos VALUES (?,?,?,?,?,?)",
              input.ownerId,
              input.scopeId,
              input.idempotencyKey,
              fingerprint,
              todo.id,
              JSON.stringify(input),
            );
            return { todoId: todo.id };
          });
        },
      },
    };
    this.inbox = new PersonalInboxService(inboxOptions);
    this.archive = new KnowledgeArchiveService({
      database,
      root: path.join(options.root, "knowledge-archive"),
      learning: options.learning,
    });
    this.archiveContext = createArchiveContextResolver(this.archive);
    if (options.archiveAcceptanceResolver)
      this.acceptanceLearning = createAcceptanceLearningTrigger(
        this.archive,
        options.archiveAcceptanceResolver,
      );
    this.domains = new PersonalDomains(database, {
      authority: options.domainAuthority,
      codexSync: options.domainCodexSync,
    });
    this.experience = new PersonalExperienceService(database, { mode: "live" });
    this.validateReviewOrigin();
    if (options.avatarPacks) this.avatars = new AvatarPackService(options.avatarPacks);
    if (options.experienceActions)
      this.experienceActions = new ExperienceActionService(database, options.experienceActions);
    if (options.assistantShares)
      this.assistantShares = new AssistantShareService(database, options.assistantShares);
    this.mesh = new ExecutionMesh({ database });
    if (options.passwordPake)
      this.passwordPake = new PasswordPakeBroker({ ...options.passwordPake, database });
    this.market = new ExtensionMarket({
      database,
      root: path.join(options.root, "extension-market"),
      keys: options.extension?.keys ?? {},
      fetch: options.extension?.fetch,
      gitRoots: options.extension?.gitRoots,
    });
    this.extensions = new ExtensionCompatibilityService(options.extensionHostMethods);
    this.packageCoordinator = createPackageNodeCoordinator({
      database,
      mesh: this.mesh,
      ports: {
        // Verified retained packages only; remote install/stop is an injected host operation.
        resolve: (packageId) => {
          const retained = this.market.retainedVersions(packageId)[0];
          return retained
            ? { id: retained.id, version: retained.version, digest: retained.digest }
            : undefined;
        },
        install: async () => unavailable("Package node installer"),
        stop: async () => unavailable("Package node stop port"),
      },
    });
    this.browser = new BrowserCompatibilityService({ database });
    const connectorInbox = createConnectorInbox(inboxOptions);
    const authorized = (context: { ownerId: string; scopeId: string }) =>
      !this.closed &&
      context.scopeId === `personal:${context.ownerId}` &&
      (options.connectorAuthorize?.(context.ownerId) ?? context.ownerId === "owner");
    this.sources = new ConfiguredConnectorRegistry({
      db: database,
      inbox: connectorInbox,
      factories: options.connectorFactories ?? {},
      authorize: authorized,
      approveAction: options.connectorApproveAction,
    });
    if (options.mailSend || options.resolveMailSend)
      this.mailSender = new MailSendService({
        db: database,
        authorize: (identity) =>
          !this.closed &&
          identity.ownerId === "owner" &&
          identity.scopeId === "personal:owner" &&
          Boolean(this.authorities.get(identity.ownerId)?.allows("daemon.manage")) &&
          this.sources
            .list(identity)
            .some(
              (source) =>
                source.connectorId === identity.connectorId &&
                source.enabled &&
                source.kind === "mail" &&
                source.credentialRef === "daemon:persona-mail" &&
                Boolean(this.resolveMailConnection(source.account)),
            ),
        resolve: async (identity) => {
          const source = this.sources
            .list(identity)
            .find((candidate) => candidate.connectorId === identity.connectorId);
          const connection = source ? this.resolveMailConnection(source.account) : undefined;
          if (!connection)
            throw new PersonaRpcError("UNAVAILABLE", "Authorized mail send connection");
          return connection;
        },
        approve: options.mailApprove,
      });
    this.captures = new BrowserCaptureService({
      db: database,
      inbox: connectorInbox,
      now: Date.now,
      authorize: authorized,
    });
    const store = new PersonalMediaStore(database);
    this.media = new PersonalMediaApi({
      recordings: new RecordingService(store, path.join(options.root, "personal-media")),
      reviews: new ReviewService(store, {
        summarize: async () => unavailable("Review summarizer"),
        confirmAction: async () => unavailable("Original action authority"),
        schedule: async () => unavailable("Calendar"),
        voice: async () => unavailable("Voice"),
        ...options.reviews,
      }),
      calls: new UrgentCallService(
        store,
        options.calls ?? {
          dial: async () => unavailable("Native calling bridge"),
          stop: async () => unavailable("Native calling bridge"),
          fallback: async () => unavailable("Delivery"),
        },
      ),
      subscriptions: new SubscriptionService(
        store,
        options.subscriptions ?? {
          catalog: () => [],
          runTool: async () => unavailable("Subscription tools"),
          deliver: async () => unavailable("Subscription delivery"),
        },
      ),
      authorize: () => true,
      transcription: options.transcription,
      minutes: options.minutes,
      reconciliation: options.reconciliation,
    });
  }
  async start(): Promise<void> {
    await this.archive.recover();
    this.devices.recoverOnStartup();
    this.nativeAdmission.recoverOnStartup();
    this.startEffectSweep();
    // Credentials can be removed between boots. Storage remains usable; explicit sync retries.
    try {
      await this.sources.restore();
    } catch (error) {
      this.options.onError?.(error);
    }
  }
  async close(): Promise<void> {
    this.closed = true;
    for (const p of this.nativeAdmission.sweep()) this.devices.disconnect(p);
    this.nativeAdmission.close();
    this.devices.sweep();
    this.authorities.clear();
    this.authoritySources.clear();
    clearInterval(this.sweepTimer);
    await this.options.callHost?.drain();
    this.sources.stop();
    await Promise.all([...this.continuations.values()].map((binding) => binding.peer.close()));
    this.continuations.clear();
    await this.extensions.close();
    this.extensionRuns.clear();
  }
  private validateReviewOrigin(): void {
    const origin = this.options.reviewOrigin;
    if (!origin) return;
    const parsed = new URL(origin);
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash
    )
      throw new PersonaRpcError("INVALID_INPUT", "Canonical HTTPS review origin required");
  }

  private resolveMailConnection(account: string): MailSendConnection | undefined {
    if (this.options.resolveMailSend) return this.options.resolveMailSend(account);
    return account === this.options.mailSend?.smtp.auth?.user ? this.options.mailSend : undefined;
  }
  archiveAccess(ownerId: string): ArchiveAccess {
    return { ownerId, projectIds: [], assistantIds: [] };
  }
  archiveImporter(ownerId: string): KnowledgeArchiveImporter {
    return new KnowledgeArchiveImporter(this.archive, this.archiveAccess(ownerId));
  }
  runArchiveLoop(
    ownerId: string,
    sourceId: string,
    port: ArchiveLoopPort,
  ): ReturnType<typeof runArchiveLoop> {
    return runArchiveLoop({
      service: this.archive,
      access: this.archiveAccess(ownerId),
      sourceId,
      port,
    });
  }
  /** Claim once and deliver; a missing delivery port still claims so the caller can surface the reminder. */
  async claimDueReminders(ownerId: string, limit?: number): Promise<TaskReminder[]> {
    const reminders = this.tasks.claimReminders({
      ownerId,
      now: new Date().toISOString(),
      limit,
    });
    if (reminders.length && this.options.deliverReminders)
      await this.options.deliverReminders(reminders);
    return reminders;
  }
  private startEffectSweep(): void {
    if (
      this.sweepTimer ||
      (!this.options.native &&
        !this.options.extension &&
        !this.options.meshContinuation &&
        !this.options.callHost)
    )
      return;
    this.sweepTimer = setInterval(() => {
      try {
        if (this.options.native) this.devices.sweep();
        for (const p of this.nativeAdmission.sweep()) this.devices.disconnect(p);
        for (const p of this.authoritySources.keys()) this.refreshAuthority(p);
      } catch (error) {
        this.options.onError?.(error);
      }
      if (this.options.callHost)
        void this.options.callHost.sweep().catch((error) => this.options.onError?.(error));
      for (const [runId, ownerId] of this.extensionRuns) {
        const authority = this.authorities.get(ownerId);
        if (!authority?.allows("daemon.manage") || !authority.allows("workspace.write")) {
          this.extensionRuns.delete(runId);
          void this.extensions.stop(runId, ownerId).catch((error) => this.options.onError?.(error));
        }
      }
      for (const [connectionId, binding] of this.continuations) {
        const authority = binding.authority;
        if (!authority?.allows("daemon.manage") || !authority.allows("workspace.write")) {
          this.continuations.delete(connectionId);
          void binding.peer.close().catch((error) => this.options.onError?.(error));
        }
      }
    }, 1000);
    this.sweepTimer.unref();
  }
  capabilities(authority?: PersonaAuthority) {
    const has = (effect: unknown, permissions: DaemonPermission[] = ["daemon.manage"]) =>
      Boolean(
        effect &&
        authority?.principalId === "owner" &&
        permissions.every((p) => authority.allows(p)),
      );
    const executionPermissions: DaemonPermission[] = ["daemon.manage", "workspace.write"];
    const reviews = this.options.reviews ?? {};
    return {
      storage: true,
      operations: PERSONA_OPERATIONS,
      taskExecution: has(this.options.execution, executionPermissions),
      memoryLearning: has(this.options.learning),
      inboxDelivery: Boolean(this.options.inboxDelivery),
      nativeBridge: Boolean(
        this.options.native && authority && this.options.native.resolve(authority.principalId),
      ),
      mailSend: has(this.mailSender),
      mail: has(this.options.connectorFactories?.mail, ["daemon.read"]),
      github: has(this.options.connectorFactories?.github, ["daemon.read"]),
      lark: has(this.options.connectorFactories?.lark, ["daemon.read"]),
      wecom: has(this.options.connectorFactories?.wecom, ["daemon.read"]),
      imessage: has(this.options.connectorFactories?.imessage, ["daemon.read"]),
      browserCapture: true,
      extensionExecution: has(this.options.extension?.resolve, executionPermissions),
      extensionMarket: has(
        this.options.extension && Object.keys(this.options.extension.keys).length,
        ["daemon.read"],
      ),
      meshExecution: has(this.options.meshRuntime, executionPermissions),
      nativeHistory: has(this.options.nativeHistory, ["daemon.read"]),
      meshContinuation: has(this.options.meshContinuation, executionPermissions),
      passwordPake: has(this.passwordPake),
      extensionImport: true,
      extensionSdkPreparation: true,
      extensionDependencyPlanning: true,
      mediaEffects: has(
        [
          reviews.summarize,
          reviews.confirmAction,
          reviews.voice,
          this.options.subscriptions,
          this.options.minutes,
          this.options.transcription,
        ].some(Boolean),
      ),
      mediaSummary: has(reviews.summarize),
      mediaConfirmAction: has(reviews.confirmAction),
      mediaWeeklyTodos: has(reviews.todos),
      mediaWeeklyAssistantRhythm: has(reviews.assistantMessages),
      mediaVoiceArtifact: has(reviews.voice),
      mediaCalendar: has(reviews.schedule),
      mediaCalendarCancel: has(reviews.cancelSchedule),
      mediaTranscription: has(this.options.transcription),
      mediaMinutes: has(this.options.minutes),
      mediaCalls: has(this.options.calls),
      mediaCallOutcomes: true,
      mediaMaterials: true,
      mediaSubscriptions: has(this.options.subscriptions),
      mediaSubscriptionTools: has(this.options.subscriptions)
        ? this.options
            .subscriptions!.catalog()
            .filter((tool) => tool.readonly)
            .map((tool) => tool.name)
        : [],
      avatarPacks: Boolean(this.avatars),
      experienceActions: has(this.experienceActions, executionPermissions),
      assistantShares: has(this.assistantShares),
      experienceSend: has(this.options.assistant, executionPermissions),
      health: Boolean(authority && this.options.health?.(authority)),
    };
  }
  hostAllows(permission: DaemonPermission): boolean {
    return !this.closed && Boolean(this.authorities.get("owner")?.allows(permission));
  }
  experienceSettings(ownerId: string) {
    return (
      this.options.database.read((sql) =>
        sql.get<{ revision: number; avatar: string }>(
          "SELECT revision,avatar FROM persona_experience_settings WHERE owner=?",
          ownerId,
        ),
      ) ?? { revision: 0, avatar: "persona" }
    );
  }
  private async setExperienceSettings(ownerId: string, raw: Input) {
    const input = z
      .strictObject({
        expectedRevision: z.number().int().nonnegative(),
        avatar: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/),
      })
      .parse(raw);
    const builtins = [
      "persona",
      "persona-visor",
      "persona-circuit",
      "persona-pixel",
      "persona-facet",
      "persona-blob",
    ];
    if (
      !builtins.includes(input.avatar) &&
      !(await this.avatars?.list())?.some((p) => p.id === input.avatar)
    )
      throw new PersonaRpcError("INVALID_INPUT", "Avatar pack is not installed");
    return this.options.database.write((sql) => {
      const previous = this.experienceSettings(ownerId);
      if (previous.revision !== input.expectedRevision)
        throw new PersonaRpcError("CONFLICT", "Avatar settings revision changed");
      const next = { revision: previous.revision + 1, avatar: input.avatar };
      sql.run(
        "INSERT INTO persona_experience_settings VALUES (?,?,?) ON CONFLICT(owner) DO UPDATE SET revision=excluded.revision,avatar=excluded.avatar",
        ownerId,
        next.revision,
        next.avatar,
      );
      return next;
    });
  }
  private async updateAuthority(authority: PersonaAuthority): Promise<void> {
    if (!authority.principalId || this.closed) return;
    this.refreshAuthority(authority.principalId);
    let sources = this.authoritySources.get(authority.principalId);
    if (!sources) this.authoritySources.set(authority.principalId, (sources = new Map()));
    const key = authority.sourceKey ?? authority.principalId;
    if (!sources.has(key) && sources.size >= 128)
      throw new PersonaRpcError("CONFLICT", "Owner source capacity exceeded");
    sources.set(key, authority);
    this.refreshAuthority(authority.principalId);
    if (authority.allows("daemon.manage") && authority.allows("workspace.write")) return;
    for (const [runId, ownerId] of this.extensionRuns) {
      if (ownerId !== authority.principalId) continue;
      this.extensionRuns.delete(runId);
      await this.extensions.stop(runId, ownerId);
    }
    for (const [connectionId, binding] of this.continuations) {
      if (
        binding.ownerId !== authority.principalId ||
        (binding.authority.sourceKey ?? binding.ownerId) !== key
      )
        continue;
      this.continuations.delete(connectionId);
      await binding.peer.close();
    }
  }
  private refreshAuthority(principal: string) {
    const sources = this.authoritySources.get(principal);
    if (!sources) return;
    for (const [key, authority] of sources)
      if (!authority.allows("daemon.read")) sources.delete(key);
    const active = [...sources.values()];
    const chosen =
      active.find((a) => a.allows("daemon.manage") && a.allows("workspace.write")) ?? active[0];
    if (chosen) this.authorities.set(principal, chosen);
    else {
      this.authorities.delete(principal);
      this.authoritySources.delete(principal);
    }
  }
  assertHostEffectAuthority(ownerId: string): void {
    const authority = this.authorities.get(ownerId);
    if (
      this.closed ||
      ownerId !== "owner" ||
      !authority?.allows("daemon.read") ||
      !authority.allows("daemon.manage")
    )
      throw new PersonaRpcError(
        "FORBIDDEN",
        "Original host effects require active daemon owner authority",
      );
  }
  async dispatch(request: PersonaRequest, authority: PersonaAuthority): Promise<PersonaResponse> {
    const { requestId, module, operation } = request.payload;
    const type =
      request.type === "persona.query.request"
        ? "persona.query.response"
        : "persona.mutate.response";
    try {
      const lane = request.type === "persona.query.request" ? "query" : "mutate";
      await this.updateAuthority(authority);
      if (
        !authority.principalId ||
        !authority.allows(lane === "query" ? "daemon.read" : "daemon.manage")
      )
        throw new PersonaRpcError("FORBIDDEN", "Authenticated read/manage permission is required");
      if (this.closed) unavailable("Persona runtime");
      if (!isPersonaOperation(module, lane, operation))
        throw new PersonaRpcError(
          "INVALID_OPERATION",
          `Operation is not allowed in ${module}/${lane}`,
        );
      const raw = request.payload.input ?? {};
      const input = z.record(z.string(), z.unknown()).parse(raw);
      // Identity-bearing fields are exclusively supplied by the authenticated daemon boundary.
      for (const key of [
        "ownerId",
        "scopeId",
        "scope",
        "principal",
        "principalId",
        "actorId",
        "permissions",
        "projectIds",
        "assistantIds",
        "healthGrantId",
      ]) {
        if (Object.hasOwn(input, key))
          throw new PersonaRpcError("FORBIDDEN", `Client-supplied ${key} is not accepted`);
      }
      const ownerId = authority.principalId;
      if (Object.hasOwn(input, "nativeToken") && !["native-host", "device-tools"].includes(module))
        throw new PersonaRpcError(
          "FORBIDDEN",
          "Native credentials cannot authorize account operations",
        );
      const scoped = { ...input, ownerId, scopeId: `personal:${ownerId}` };
      let result: unknown;
      if (operation === "capabilities") result = this.capabilities(authority);
      else result = await this.invoke(module, operation, input, scoped, authority);
      // Service voids are represented by JSON null, not omitted success payloads.
      const json = JSON.parse(JSON.stringify(result ?? null)) as PersonaJson;
      return { type, payload: { requestId, module, operation, result: json } };
    } catch (error) {
      const code = errorCode(error);
      const message =
        error instanceof Error && error.message ? error.message : "Persona operation failed";
      return {
        type,
        payload: {
          requestId,
          module,
          operation,
          error: { code, message: message.slice(0, 2000) },
        },
      };
    }
  }
  // This explicit switch is the fixed adapter boundary for ten independent modules.
  // oxlint-disable-next-line complexity
  private async invoke(
    module: string,
    operation: string,
    input: Input,
    scoped: Input & { ownerId: string; scopeId: string },
    authority: PersonaAuthority,
  ): Promise<unknown> {
    const ownerId = authority.principalId;
    switch (module) {
      case "native-host": {
        if (!this.options.native) unavailable("Original Agent native permission resolver");
        const service = this.nativeAdmission;
        const deviceOperations = [
          "register",
          "connect",
          "disconnect",
          "claim",
          "receipt",
          "nextConfirmation",
          "confirm",
          "calls.register",
          "calls.signals",
          "calls.respond",
        ];
        const { nativeToken, ...body } = input;
        const principal = nativeToken === undefined ? null : service.bind(authority, nativeToken);
        if (deviceOperations.includes(operation) && !principal)
          throw new PersonaRpcError("FORBIDDEN", "Enrolled device principal required");
        if (principal && ![...deviceOperations, "get", "result"].includes(operation))
          throw new PersonaRpcError(
            "FORBIDDEN",
            "Device role cannot manage owner devices or requests",
          );
        const handlers: Record<string, Handler> = {
          enroll: (i) => service.enroll(authority, i),
          approve: (i) => service.approve(authority, i),
          redeem: (i) => service.redeem(authority, i),
          pairs: () => service.pairs(authority),
          devices: () => service.devices(authority),
          register: (i) => service.register(principal!, i),
          connect: () => service.connect(principal!),
          disconnect: () => {
            this.devices.disconnect(principal!);
            return service.disconnect(principal!);
          },
          claim: () => service.claim(principal!),
          receipt: (i) => service.receipt(principal!, i),
          nextConfirmation: () => service.nextConfirmation(principal!),
          confirm: (i) => service.confirm(principal!, i),
          enqueue: (i) => service.enqueue(authority, i),
          get: (i) =>
            principal ? service.getDevice(principal, id(i)) : service.get(authority, id(i)),
          result: (i) =>
            (principal ? service.getDevice(principal, id(i)) : service.get(authority, id(i)))
              .receipt,
          cancel: (i) => service.cancel(authority, id(i)),
          revoke: (i) => {
            const deviceId = id(i, "deviceId");
            this.devices.disconnect(`device:${deviceId}`);
            return service.revoke(authority, deviceId);
          },
          setCapabilities: (i) => service.setCapabilities(authority, i),
          "calls.register": (i) => {
            if (!this.options.callHost) unavailable("Original session call bridge");
            return this.options.callHost.register(principal!, i);
          },
          "calls.signals": () => {
            if (!this.options.callHost) unavailable("Original session call bridge");
            return this.options.callHost.signals(principal!);
          },
          "calls.respond": (i) => {
            if (!this.options.callHost) unavailable("Original session call bridge");
            return this.options.callHost.respond(principal!, i);
          },
        };
        return handlers[operation]!(body);
      }
      case "personal-tasks": {
        if (["launch", "launchPlan", "recover"].includes(operation) && !this.options.execution)
          unavailable("Authorized AgentManager execution");
        const execution = this.options.execution?.(authority);
        const service = new PersonalTaskService({
          store: this.tasks,
          execution,
          authorize: async ({ todo, operation: taskOperation }) => {
            if (!authority.allows("daemon.manage") || !authority.allows("workspace.write"))
              return false;
            if (taskOperation === "launch") await execution?.admit?.(todo);
            return true;
          },
        });
        if (["cancel", "park", "takeover", "rework"].includes(operation)) {
          PersonalTaskControlSchema.parse({ ...input, ownerId });
          const todo = service.getTodo({
            ownerId,
            todoId: id(input, "todoId"),
          });
          if (input.expectedRevision !== todo.revision)
            throw new PersonaRpcError("CONFLICT", "Todo revision changed before Agent control");
          if (todo.activeRunId) {
            const run = service.getRun({ ownerId, runId: todo.activeRunId });
            if (!this.options.controlAgent) unavailable("Original Agent control");
            await this.options.controlAgent(authority, run.agentId);
          }
        }
        const handlers = bind(service, [
          "createTodo",
          "updateTodo",
          "completeTodo",
          "reopenTodo",
          "getTodo",
          "listTodos",
          "transitionTodo",
          "setDependencies",
          "createPlan",
          "editPlan",
          "publishPlan",
          "getPlan",
          "listPlans",
          "getRun",
          "listRuns",
          "listReviews",
          "listEvents",
          "launch",
          "launchPlan",
          "recover",
          "review",
          "rework",
          "park",
          "takeover",
          "cancel",
        ]);
        if (operation === "claimReminders")
          return this.claimDueReminders(ownerId, input.limit as number | undefined);
        if (operation === "supervise") {
          if (this.options.supervise) return this.options.supervise(authority);
          const runs = this.tasks
            .listRuns({ ownerId })
            .filter((run) => run.status === "succeeded" || run.status === "failed");
          return {
            ownerId,
            reviewableRuns: runs.map((run) => ({
              runId: run.id,
              todoId: run.todoId,
              agentId: run.agentId,
              status: run.status,
              updatedAt: run.updatedAt,
            })),
          };
        }
        // Assistant selection is trusted server-side, never client-supplied.
        const { assistantId: _assistantId, ...taskInput } = input;
        const result = handlers[operation]!({ ...taskInput, ownerId });
        if (
          operation === "review" &&
          this.acceptanceLearning &&
          (result as { decision?: string })?.decision === "accept"
        ) {
          const review = result as { id: string; runId: string };
          void this.acceptanceLearning(this.archiveAccess(ownerId), {
            reviewId: review.id,
            memory: {
              title: this.tasks.getTodo({
                ownerId,
                todoId: this.tasks.getRun({ ownerId, runId: review.runId }).todoId,
              }).title,
              category: "decision",
              content: "Accepted task completion captured as learned experience.",
              keywords: [],
            },
          }).catch((error) => this.options.onError?.(error));
        }
        return result;
      }
      case "inbox": {
        if (
          ["reply", "forward", "reconcileDelivery"].includes(operation) &&
          !this.options.inboxDelivery
        )
          unavailable("Original Inbox delivery authority");
        if (["followup", "reconcileFollowup"].includes(operation) && !this.options.inboxFollowup)
          unavailable("Original Inbox follow-up custody adapter");
        return bind(this.inbox, [
          "list",
          "listPage",
          "get",
          "history",
          "historyPage",
          "getVersion",
          "journal",
          "getSettings",
          "folders",
          "getOperation",
          "getTodoLink",
          "todoSources",
          "retriage",
          "followup",
          "getFollowup",
          "followups",
          "reconcileFollowup",
          "configureRules",
          "createFolder",
          "updateItemWithReceipt",
          "saveDraftWithReceipt",
          "batchDone",
          "undo",
          "merge",
          "unmerge",
          "convertToTodo",
          "reply",
          "forward",
          "reconcileDelivery",
        ])[operation]!(scoped);
      }
      case "knowledge-archive": {
        if (["proposeLearning", "decideLearning"].includes(operation) && !this.options.learning)
          unavailable("Existing owner-bound memory learning");
        const api = createKnowledgeArchiveApi(this.archive, {
          ownerId,
          projectIds: [],
          assistantIds: [],
        });
        const handlers = bind(api, [
          "registerSource",
          "getSource",
          "listSources",
          "setSourceEnabled",
          "forgetSource",
          "listRecords",
          "readRecord",
          "readAttachment",
          "correctRecord",
          "listEntities",
          "listKnowledge",
          "search",
          "rebuildSearchIndex",
          "proposeLearning",
          "decideLearning",
          "getLearning",
          "listLearning",
          "learningAudit",
        ]);
        return handlers[operation]!(
          operation === "registerSource" ? { ...input, ownerId, scope: { type: "owner" } } : input,
        );
      }
      case "domains": {
        if (operation.startsWith("health.")) {
          const access = this.options.health?.(authority);
          if (!access) unavailable("Explicit health grant binding");
          const managing = ["health.authorize", "health.grants", "health.revoke"].includes(
            operation,
          );
          if (managing && (!access.manage || !authority.allows("daemon.manage")))
            throw new PersonaRpcError("FORBIDDEN", "Health management is not granted");
          const permissions: DomainPrincipal["permissions"] = managing
            ? ["health.manage"]
            : ["health.read"];
          if (!managing && authority.allows("daemon.manage")) permissions.push("health.write");
          const principal: DomainPrincipal = {
            ownerId,
            actorId: ownerId,
            scope: managing ? "personal" : "health",
            healthGrantId: access.grantId,
            permissions,
          };
          if (operation === "health.authorize" && input.id !== access.grantId)
            throw new PersonaRpcError("FORBIDDEN", "Health grant must match the daemon binding");
          return this.domains.call(
            principal,
            operation,
            operation === "health.authorize"
              ? {
                  ...input,
                  actorId: ownerId,
                  permissions: ["health.read", "health.write"],
                }
              : input,
          );
        }
        return this.domains.call(
          {
            ownerId,
            actorId: ownerId,
            scope: "personal",
            permissions: authority.allows("daemon.manage")
              ? ["domains.read", "domains.write"]
              : ["domains.read"],
          },
          operation,
          operation.startsWith("pages.") ? { ...input, scopeId: scoped.scopeId } : input,
        );
      }
      case "personal-media": {
        if (operation === "calls.bind" || operation === "calls.state") {
          if (!this.options.callHost) unavailable("Original session call bridge");
          return operation === "calls.bind"
            ? this.options.callHost.bind(authority, input)
            : this.options.callHost.state(authority, input);
        }
        if (this.options.callHost && ["calls.event", "calls.pickup"].includes(operation))
          throw new PersonaRpcError(
            "FORBIDDEN",
            "Call outcomes require an enrolled device callback",
          );
        const effects: Record<string, unknown> = {
          "recordings.transcribe": this.options.transcription,
          "minutes.generate": this.options.minutes,
          "effects.reconcile": this.options.reconciliation,
          "reviews.day": this.options.reviews?.summarize,
          "reviews.week": this.options.reviews?.summarize,
          "reviews.confirm_action": this.options.reviews?.confirmAction,
          "reviews.voice": this.options.reviews?.voice,
          "reviews.schedule": this.options.reviews?.schedule,
          "schedules.create": this.options.reviews?.schedule,
          "schedules.delete": this.options.reviews?.cancelSchedule,
          "subscriptions.poll": this.options.subscriptions,
          "subscriptions.deliver": this.options.subscriptions,
          "subscriptions.recover_poll": this.options.subscriptions,
          "subscriptions.reconcile_deliveries": this.options.subscriptions,
          "calls.dispatch": this.options.calls,
          "calls.reconcile": this.options.calls,
          "calls.pickup": this.options.calls,
          "calls.cancel": this.options.calls,
        };
        if (
          [
            "recordings.transcribe",
            "minutes.generate",
            "effects.reconcile",
            "reviews.day",
            "reviews.week",
            "reviews.confirm_action",
            "reviews.voice",
            "reviews.schedule",
            "schedules.create",
            "schedules.delete",
            "calls.dispatch",
            "calls.reconcile",
            "calls.pickup",
            "calls.cancel",
            "subscriptions.poll",
            "subscriptions.deliver",
            "subscriptions.recover_poll",
            "subscriptions.reconcile_deliveries",
          ].includes(operation) &&
          !effects[operation]
        )
          unavailable("Personal media effect adapter");
        return this.media.dispatch(
          { ownerId, principalId: ownerId },
          `personal_media.${operation}`,
          input,
        );
      }
      case "connector-runtime": {
        const api = createConnectorApi({
          sources: this.sources,
          captures: this.captures,
        });
        const context = { ownerId, scopeId: scoped.scopeId };
        if (operation === "sourceCapabilities") return api.capabilities(input, context);
        if (operation === "discover") {
          const result = [];
          for (const source of this.sources.list(context)) {
            if (!source.enabled) continue;
            try {
              result.push({
                connectorId: source.connectorId,
                kind: source.kind,
                account: source.account,
                capabilities: await api.capabilities(source, context),
              });
            } catch (error) {
              result.push({
                connectorId: source.connectorId,
                kind: source.kind,
                capabilities: [],
                error: {
                  code: errorCode(error),
                  message: error instanceof Error ? error.message : "Source unavailable",
                },
              });
            }
          }
          return result;
        }
        if (operation === "query") {
          const read = z
            .enum(["search", "archive", "history", "threads", "files", "settle"])
            .parse(input.operation);
          return api.call({ ...input, operation: read }, context);
        }
        if (
          [
            "call",
            "search",
            "archive",
            "history",
            "threads",
            "files",
            "settle",
            "actions",
          ].includes(operation)
        )
          return api.call(operation === "call" ? input : { ...input, operation }, context);
        if (operation === "list") return api.list({ ownerId, scopeId: scoped.scopeId });
        if (operation === "sendMail") {
          if (!this.mailSender) unavailable("Authorized mail sender");
          const request = MailSendRequestSchema.parse(scoped);
          if (!this.resolveMailConnection(request.from))
            throw new PersonaRpcError("FORBIDDEN", "Mail From must match a bound source account");
          return this.mailSender.send(request);
        }
        if (operation === "sync") {
          const source = this.sources
            .list({ ownerId, scopeId: scoped.scopeId })
            .find((s) => s.connectorId === input.connectorId);
          if (source?.enabled && !Object.hasOwn(this.options.connectorFactories ?? {}, source.kind))
            unavailable("Authorized source resolver");
        }
        if (
          operation === "configure" &&
          input.enabled !== false &&
          (typeof input.kind !== "string" ||
            !Object.hasOwn(this.options.connectorFactories ?? {}, input.kind))
        )
          unavailable("Authorized source resolver");
        const handlers: Record<string, Handler> = {
          configure: (i) => api.configure(i, { ownerId, scopeId: scoped.scopeId }),
          revoke: (i) => api.revoke(i, { ownerId, scopeId: scoped.scopeId }),
          sync: (i) => api.sync(i, { ownerId, scopeId: scoped.scopeId }),
          submit: (i) => api.submit(i, { ownerId, scopeId: scoped.scopeId }),
        };
        return handlers[operation]!(input);
      }
      case "personal-experience": {
        if (["send", "pendingPermissions", "respondToPermission"].includes(operation)) {
          if (!this.options.assistant) unavailable("Main Assistant conversation authority");
          return this.options.assistant(
            authority,
            operation as "send" | "pendingPermissions" | "respondToPermission",
            input,
          );
        }
        const service = this.experience;
        const principal = {
          ownerId,
          scopes: authority.allows("daemon.manage")
            ? [
                "experience:read",
                "experience:write",
                "experience:review",
                "experience:send",
                "experience:share",
              ]
            : ["experience:read", "experience:review"],
        };
        if (operation.startsWith("actions.")) {
          if (!this.experienceActions) unavailable("Original experience action registry");
          const ports = this.options.experienceActions!;
          const allowed = () =>
            ownerId === "owner" &&
            authority.allows("daemon.read") &&
            authority.allows("daemon.manage") &&
            authority.allows("workspace.write");
          if (!allowed())
            throw new PersonaRpcError(
              "FORBIDDEN",
              "Original action requires this session's owner workspace authority",
            );
          const actionService = new ExperienceActionService(this.options.database, {
            source: (p, submission) => (allowed() ? ports.source(p, submission) : undefined),
            authorize: async (p, action) =>
              allowed() && (await ports.authorize(p, action)) && allowed(),
            deliver: (p, effect) =>
              allowed()
                ? ports.deliver(p, effect)
                : Promise.resolve({ outcome: "not_sent" as const }),
          });
          const handlers: Record<string, Handler> = {
            "actions.register": (i) =>
              actionService.register(principal, i as Parameters<typeof actionService.register>[1]),
            "actions.get": (i) => actionService.get(principal, id(i)),
            "actions.cancel": (i) => actionService.cancel(principal, id(i)),
            "actions.deliver": (i) => actionService.deliver(principal, id(i)),
            "actions.recover": () => actionService.recoverInterrupted(principal),
          };
          return handlers[operation]!(input);
        }
        if (operation.startsWith("shares.")) {
          if (!this.assistantShares) unavailable("Original Assistant share snapshot");
          if (operation === "shares.read") {
            const token = z
              .string()
              .regex(/^[A-Za-z0-9_-]{43}$/)
              .parse(input.token);
            const row = this.options.database.read((sql) =>
              sql.get<{ payload: string }>(
                "SELECT payload FROM experience_shares WHERE owner_id=? AND token_hash=?",
                ownerId,
                createHash("sha256").update(token).digest("hex"),
              ),
            );
            if (!row)
              throw new PersonaRpcError("FORBIDDEN", "Share is not owned by this principal");
            const conversationId = z
              .object({ request: z.object({ conversationId: z.string() }) })
              .parse(JSON.parse(row.payload)).request.conversationId;
            await this.options.assistantShares?.prepare?.(ownerId, conversationId);
            return this.assistantShares.read(token);
          }
          if (operation === "shares.source" || operation === "shares.create") {
            const snapshot = await this.options.assistantShares?.prepare?.(
              ownerId,
              id(input, "conversationId"),
            );
            if (operation === "shares.source")
              return (
                snapshot ??
                this.options.assistantShares?.source(principal, id(input, "conversationId")) ??
                null
              );
            if (!authority.allows("daemon.manage"))
              throw new PersonaRpcError("FORBIDDEN", "Assistant share authority changed");
          }
          return operation === "shares.create"
            ? this.assistantShares.create(
                principal,
                input as Parameters<AssistantShareService["create"]>[1],
              )
            : this.assistantShares.revoke(principal, id(input));
        }
        const handlers: Record<string, Handler> = {
          info: () => ({
            ...service.info(),
            canSend: Boolean(
              this.options.assistant &&
              authority.allows("workspace.write") &&
              authority.allows("daemon.manage"),
            ),
            reviewPortalUrl: this.options.reviewOrigin
              ? new URL("/persona-review", this.options.reviewOrigin).href
              : null,
            sharePortalUrl:
              this.options.reviewOrigin && this.assistantShares
                ? new URL("/persona-shares/view", this.options.reviewOrigin).href
                : null,
            settings: this.experienceSettings(ownerId),
          }),
          getSettings: () => this.experienceSettings(ownerId),
          setSettings: (i) => this.setExperienceSettings(ownerId, i),
          "avatars.list": () => this.avatars?.list() ?? [],
          "avatars.file": async (i) => {
            if (!this.avatars) unavailable("Configured avatar packs");
            const file = await this.avatars.file(
              id(i),
              id(i, "name"),
              typeof i.revision === "string" ? i.revision : undefined,
            );
            return { ...file, bytes: undefined, bytesBase64: file.bytes.toString("base64") };
          },
          listCards: (i) => service.listCards(principal, id(i, "conversationId")),
          listSubmissions: (i) => service.listSubmissions(principal, id(i, "cardId")),
          reviewEvents: (i) => service.reviewEvents(principal, id(i, "reviewId")),
          ownerComment: (i) =>
            service.ownerComment(principal, i as Parameters<typeof service.ownerComment>[1]),
          listReviews: () => service.listReviews(principal),
          getReview: (i) => service.getReview(principal, id(i)),
          createCard: (i) =>
            service.createCard(principal, i as Parameters<typeof service.createCard>[1]),
          updateCard: (i) =>
            service.updateCard(principal, i as Parameters<typeof service.updateCard>[1]),
          submitCard: (i) =>
            service.submitCard(principal, i as Parameters<typeof service.submitCard>[1]),
          createReview: (i) =>
            service.createReview(principal, i as Parameters<typeof service.createReview>[1]),
          createInvite: (i) =>
            service.createInvite(principal, i as Parameters<typeof service.createInvite>[1]),
          revokeReview: (i) => service.revokeReview(principal, id(i)),
          revokeInvite: (i) =>
            service.revokeInvite(principal, i as Parameters<typeof service.revokeInvite>[1]),
          resolveComment: (i) =>
            service.resolveComment(principal, i as Parameters<typeof service.resolveComment>[1]),
          send: () => unavailable("Main Assistant conversation send"),
        };
        return handlers[operation]!(input);
      }
      case "device-tools": {
        const { nativeToken, ...body } = input;
        const principal =
          nativeToken === undefined
            ? authority.principalId
            : this.nativeAdmission.bind(authority, nativeToken);
        const deviceOperations = [
          "register",
          "connect",
          "disconnect",
          "claim",
          "receipt",
          "reconcile",
          "nextConfirmation",
          "confirm",
          "get",
          "result",
        ];
        if (nativeToken !== undefined && !deviceOperations.includes(operation))
          throw new PersonaRpcError("FORBIDDEN", "Device role cannot manage owner device requests");
        if (
          [
            "enqueue",
            "confirm",
            "revise",
            "register",
            "connect",
            "disconnect",
            "claim",
            "receipt",
            "reconcile",
            "nextConfirmation",
          ].includes(operation) &&
          !this.options.native
        )
          unavailable("Authenticated native device bridge and original Agent permission");
        const service = this.devices;
        const handlers: Record<string, Handler> = {
          register: (i) => service.register(principal, i),
          connect: () => service.connect(principal),
          disconnect: () => service.disconnect(principal),
          claim: () => service.claim(principal),
          receipt: (i) => service.receipt(principal, i),
          reconcile: () => service.reconcile(principal),
          enqueue: (i) => service.enqueue(principal, i),
          confirm: (i) => service.confirm(principal, i),
          revise: (i) => service.revise(principal, i),
          setCapabilities: (i) => service.setCapabilities(principal, i),
          devices: () => service.devices(principal),
          get: (i) => service.get(principal, id(i)),
          result: (i) => service.result(principal, id(i)),
          nextConfirmation: () => service.nextConfirmation(principal),
          setPrimary: (i) =>
            service.setPrimary(principal, i.deviceId === null ? null : id(i, "deviceId")),
          revoke: (i) => service.revoke(principal, id(i, "deviceId")),
          cancel: (i) => service.cancel(principal, id(i)),
        };
        return handlers[operation]!(body);
      }
      case "execution-mesh": {
        if (operation.startsWith("host.")) {
          const receiver = this.options.meshHost;
          if (!receiver) unavailable("Enrolled host mesh receiver");
          if (operation === "host.resume") return receiver.resume(authority, input);
          if (operation === "host.reset") return receiver.reset(authority, input);
          return receiver.forward(authority, input);
        }
        if (operation === "nativeHistory") {
          const adapters = {
            ...this.options.nativeHistory?.(authority),
            ...this.options.residentRuntime?.(authority),
          };
          if (Object.keys(adapters).length === 0)
            unavailable("Configured original provider or resident runtime history");
          return new RuntimeBridge({ database: this.options.database, adapters }).history(
            id(input, "adapter"),
            id(input, "sessionId"),
            ownerId,
            MeshHistoryQuerySchema.parse(input.query),
          );
        }
        if (operation === "package.list") {
          const nodeId = id(input, "nodeId");
          if (!this.mesh.nodes(ownerId).some((node) => node.id === nodeId))
            throw new PersonaRpcError("FORBIDDEN", "Package node is not owned by this principal");
          return this.packageCoordinator.list(nodeId, ownerId);
        }
        if (operation.startsWith("password.")) {
          if (!this.passwordPake) unavailable("Pinned OPAQUE module and provisioned credentials");
          return operation === "password.start"
            ? this.passwordPake.start(input as Parameters<PasswordPakeBroker["start"]>[0])
            : this.passwordPake.finish(input as Parameters<PasswordPakeBroker["finish"]>[0]);
        }
        if (operation.startsWith("connection.")) {
          const connectionId = id(input, "connectionId");
          if (operation === "connection.open") {
            if (!this.options.meshContinuation)
              unavailable("Existing authenticated mesh transport");
            if (this.continuations.has(connectionId) || this.continuations.size >= 64)
              throw new PersonaRpcError("CONFLICT", "Mesh connection identity or capacity denied");
            const peer = this.options.meshContinuation(authority, input);
            this.continuations.set(connectionId, { ownerId, peer, authority });
            this.startEffectSweep();
            try {
              return { state: await peer.recover() };
            } catch (error) {
              this.continuations.delete(connectionId);
              await peer.close();
              throw error;
            }
          }
          const binding = this.continuations.get(connectionId);
          if (!binding || binding.ownerId !== ownerId)
            throw new PersonaRpcError(
              "FORBIDDEN",
              "Mesh connection is not owned by this principal",
            );
          const peer = binding.peer;
          if (operation === "connection.state") return { state: peer.state };
          if (operation === "connection.lost") {
            peer.lost(z.number().int().nonnegative().parse(input.cursor));
            return { state: peer.state };
          }
          if (operation === "connection.recover") return { state: await peer.recover() };
          if (operation === "connection.forward")
            return peer.forward(input.frame as Parameters<MeshContinuation["forward"]>[0]);
          this.continuations.delete(connectionId);
          await peer.close();
          return null;
        }
        if (["history", "mutate"].includes(operation)) {
          const ports = this.options.meshRuntime?.(authority);
          if (!ports) unavailable("Existing provider mesh lease binding");
          const bridge = new RuntimeBridge({
            database: this.options.database,
            adapters: ports.adapters,
          });
          const coordinator = new LeaseRuntimeCoordinator(this.mesh, bridge, ports.nodes);
          const leaseInput = z
            .object({
              leaseId: z.string().min(1),
              fence: z.number().int().positive(),
            })
            .parse(input);
          const lease = this.mesh.validateLease(leaseInput.leaseId, leaseInput.fence, ownerId);
          if (operation === "mutate") {
            const command = z.record(z.string(), z.unknown()).parse(input.command);
            if (Object.hasOwn(command, "principal"))
              throw new PersonaRpcError(
                "FORBIDDEN",
                "Client-supplied mesh principal is not accepted",
              );
            return coordinator.mutate(
              lease,
              MeshMutationSchema.parse({ ...command, principal: ownerId }),
            );
          }
          return coordinator.history(
            lease,
            id(input, "adapter"),
            id(input, "sessionId"),
            ownerId,
            MeshHistoryQuerySchema.parse(input.query),
          );
        }
        const positive = (key: string) => z.number().int().positive().parse(input[key]);
        const handlers: Record<string, Handler> = {
          group: (i) => {
            const group = this.mesh.group(id(i));
            if (group && group.principal !== ownerId)
              throw new PersonaRpcError("FORBIDDEN", "Mesh group owner changed");
            return group ?? null;
          },
          elect: (i) => {
            const e = PersonaMeshElectionSchema.parse(i);
            return this.mesh.elect(e.group, e.center, e.term, ownerId);
          },
          discover: (i) =>
            this.mesh.discover({ ...PersonaMeshPeerSchema.parse(i), principal: ownerId }),
          registerPath: (i) => {
            const candidate = PersonaMeshPathSchema.parse(i);
            if (
              !this.mesh
                .nodes(ownerId)
                .some((n) => n.id === candidate.nodeId && n.pin === candidate.pin && !n.revoked)
            )
              throw new PersonaRpcError("FORBIDDEN", "Mesh path owner or identity changed");
            return this.mesh.path(candidate);
          },
          reserve: (i) =>
            this.mesh.reserve(MeshReservationRequestSchema.parse({ ...i, principal: ownerId })),
          renew: (i) => this.mesh.renew(id(i), positive("fence"), ownerId, positive("ttlMs")),
          release: (i) => this.mesh.release(id(i), positive("fence"), ownerId),
          validateLease: (i) => this.mesh.validateLease(id(i), positive("fence"), ownerId),
          nodes: () => this.mesh.nodes(ownerId),
          registerNode: (i) =>
            this.mesh.registerNode({ ...i, principal: ownerId } as Parameters<
              ExecutionMesh["registerNode"]
            >[0]),
          registerPool: (i) =>
            this.mesh.registerPool({ ...i, principal: ownerId } as Parameters<
              ExecutionMesh["registerPool"]
            >[0]),
          heartbeat: (i) => this.mesh.heartbeat(id(i), ownerId, id(i, "pin")),
          revokeNode: (i) => {
            if (!this.mesh.nodes(ownerId).some((n) => n.id === id(i)))
              throw new PersonaRpcError("FORBIDDEN", "Node is not owned by this principal");
            return this.mesh.revokeNode(id(i));
          },
        };
        return handlers[operation]!(input);
      }
      case "extension-compatibility": {
        const platform = () => z.string().min(1).max(80).parse(input.platform);
        if (operation === "importManifest")
          return importPersonaManifest(
            input.manifest,
            platform(),
            z.record(z.string(), z.string()).parse(input.resolved ?? {}),
          );
        if (operation === "validateView") return validatePersonaView(input.view);
        if (operation === "planInstallation")
          return planPersonaInstallation(
            id(input),
            z.array(z.unknown()).max(128).parse(input.catalog),
            platform(),
            {},
          );
        if (operation === "prepareSdk") return preparePersonaSdk(input);
        // Capability absence precedes authorization so a missing extension host reports
        // UNAVAILABLE instead of leaking a FORBIDDEN owner gate to non-owner callers.
        if (operation === "start" && !this.options.extension)
          unavailable("Trusted extension executable and grants");
        if (ownerId !== "owner")
          throw new PersonaRpcError("FORBIDDEN", "Extension market is bound to the daemon owner");
        if (operation === "listInstalled") return this.market.listInstalled();
        if (operation === "retainedVersions")
          return this.market.retainedVersions(id(input, "packageId"));
        if (operation === "listCatalog") return this.market.listCatalog();
        const ports = this.options.extension;
        if (!ports) unavailable("Trusted extension executable and grants");
        if (operation === "installed") return this.market.installed(id(input, "packageId")) ?? null;
        if (operation === "preview" || operation === "previewPlan") {
          const encoded = z
            .object({
              catalogBase64: z.string().min(1).max(1400000),
              signatureBase64: z.string().min(1).max(88),
              keyId: z.string().min(1),
              packageId: z.string().min(1),
            })
            .strict()
            .parse(input);
          return this.market[operation]({
            bytes: Buffer.from(encoded.catalogBase64, "base64"),
            signature: Buffer.from(encoded.signatureBase64, "base64"),
            keyId: encoded.keyId,
            packageId: encoded.packageId,
          });
        }
        if (operation === "commit") return this.market.commit(id(input, "previewId"));
        if (operation === "commitPlan")
          return this.market.commitPlan(
            z.array(z.string().min(1)).min(1).max(128).parse(input.previewIds),
          );
        if (operation === "rollback")
          return this.market.rollback(id(input, "packageId"), id(input, "version"));
        if (!authority.allows("workspace.write"))
          throw new PersonaRpcError("FORBIDDEN", "Original executable authority is required");
        if (operation === "start") {
          if (!ports.resolve) unavailable("Granted extension executable");
          const installed = this.market.installed(id(input, "packageId"));
          if (!installed) unavailable("Signed installed extension");
          const manifest = await verifyInstalledExtension(installed);
          const granted = await ports.resolve(authority, installed);
          if (!granted) unavailable("Granted extension executable");
          if (!authority.allows("daemon.manage") || !authority.allows("workspace.write"))
            throw new PersonaRpcError("FORBIDDEN", "Extension execution authority changed");
          await this.extensions.start({
            ...granted,
            runId: id(input, "runId"),
            principal: ownerId,
            manifest,
            packageRoot: installed.path,
          });
          if (
            this.closed ||
            !authority.allows("daemon.manage") ||
            !authority.allows("workspace.write")
          ) {
            await this.extensions.stop(id(input, "runId"), ownerId);
            throw new PersonaRpcError("FORBIDDEN", "Extension startup authority changed");
          }
          this.extensionRuns.set(id(input, "runId"), ownerId);
          this.startEffectSweep();
          return { runId: input.runId };
        }
        if (operation === "call")
          return this.extensions.call(
            id(input, "runId"),
            ownerId,
            id(input, "contribution"),
            id(input, "method"),
            input.params ?? null,
          );
        await this.extensions.stop(id(input, "runId"), ownerId);
        this.extensionRuns.delete(id(input, "runId"));
        return null;
      }
      default:
        throw new PersonaRpcError("INVALID_OPERATION", "Unknown module");
    }
  }
}
