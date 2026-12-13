import { z } from "zod";
import {
  NativeHostClaimSchema,
  NativePairSchema,
  NativeHostCallSchema,
  type PersonaJson,
  type PersonaModule,
  type NativeHostClaim,
} from "../../../protocol/src/persona-rpc.js";
import { DeviceToolConfirmationSchema } from "../../../protocol/src/device-tools.js";
import { PersonaExecutor, type ExecutionJournal, type PersonaAdapter } from "./executor.js";
import { NativeCallConsumer, type CallSystemPort, type NativeCallSignal } from "./call-consumer.js";
import {
  ScreenTransport,
  type ScreenOperation,
  type ScreenPacketFrame,
} from "./screen-transport.js";
import {
  VIDEO_UPLOAD_CAP,
  videoFits,
  videoPrepCandidates,
  type VideoEstimate,
  type VideoPreset,
} from "./video-attach-prep.js";

export interface NativeHostClient {
  personaQuery(module: PersonaModule, operation: string, input?: PersonaJson): Promise<PersonaJson>;
  personaMutate(
    module: PersonaModule,
    operation: string,
    input?: PersonaJson,
  ): Promise<PersonaJson>;
}
export const NativeHostEnrollmentSchema = z.strictObject({
  nativeToken: z.string().min(32),
  ownerId: z.string().min(1),
  deviceId: z.string().min(1),
  principalId: z.string().startsWith("device:"),
});
export type NativeHostEnrollment = z.infer<typeof NativeHostEnrollmentSchema>;
/** Parent persists the credential securely under the selected daemon, never in daemon account auth. */
export async function enrollNativeHost(
  client: NativeHostClient,
  identity: { name: string; platform: string },
  approve: () => Promise<boolean>,
  signal?: AbortSignal,
): Promise<NativeHostEnrollment> {
  const live = () => {
    if (signal?.aborted) throw new Error("Native pairing session ended");
  };
  live();
  const pair = NativePairSchema.parse(
    await client.personaMutate("native-host", "enroll", { ...identity, role: "device" }),
  );
  live();
  const allow = await approve();
  live();
  await client.personaMutate("native-host", "approve", { ...pair, role: "device", allow });
  if (!allow) throw new Error("Native device pairing declined");
  live();
  const enrollment = NativeHostEnrollmentSchema.parse(
    await client.personaMutate("native-host", "redeem", pair),
  );
  live();
  return enrollment;
}
const requestView = z.object({ state: z.string(), claim: NativeHostClaimSchema });
export class NativeHostRunner {
  private controller = new AbortController();
  private executor?: PersonaExecutor;
  private active?: NativeHostClaim;
  private polling = false;
  private task?: Promise<void>;
  private stopping?: Promise<void>;
  private calls?: NativeCallConsumer;
  private screen?: ScreenTransport;
  constructor(
    readonly input: {
      client: NativeHostClient;
      enrollment: NativeHostEnrollment;
      name: string;
      platform: string;
      adapter: PersonaAdapter;
      journal: ExecutionJournal;
      healthOptIn: boolean;
      foreground(): boolean;
      confirm(call: z.infer<typeof NativeHostCallSchema>): Promise<boolean>;
      signal: AbortSignal;
      onError(error: unknown): void;
      /** Urgent-call consumer (gap 7). Absent means the host advertises no call consumer. */
      calls?: {
        system: CallSystemPort;
        onVoiceStart: (signal: NativeCallSignal) => Promise<boolean>;
        onVoiceStop: () => Promise<void>;
        register?: { ringing?: boolean; voice?: boolean; notifications?: boolean };
      };
      /** Bounded screen/control transport (gap 9). Default-deny when absent. */
      screen?: {
        authorize: (operation: ScreenOperation) => boolean;
        sink: (frame: ScreenPacketFrame) => Promise<void>;
        maxBytes?: number;
        maxFrames?: number;
      };
      /** Upload-cap-aware video attachment preparation (gap 19). */
      video?: { estimates?: readonly VideoEstimate[]; cap?: number };
    },
  ) {}
  private mutate(operation: string, input: Record<string, PersonaJson> = {}) {
    return this.input.client.personaMutate("native-host", operation, {
      ...input,
      nativeToken: this.input.enrollment.nativeToken,
    });
  }
  private query(operation: string, input: Record<string, PersonaJson> = {}) {
    return this.input.client.personaQuery("native-host", operation, {
      ...input,
      nativeToken: this.input.enrollment.nativeToken,
    });
  }
  async start(): Promise<void> {
    if (this.executor) throw new Error("Native host already started");
    if (this.input.signal.aborted) throw new Error("Native session ended");
    this.input.signal.addEventListener("abort", this.endSession, { once: true });
    try {
      const capabilities = await this.input.adapter.capabilities();
      this.requireLive();
      const registration = z
        .object({
          revision: z.number().int().positive(),
          ownerId: z.string(),
          deviceId: z.string(),
        })
        .parse(
          await this.mutate("register", {
            name: this.input.name,
            platform: this.input.platform,
            capabilities,
            healthOptIn: this.input.healthOptIn,
          }),
        );
      this.requireLive();
      if (
        registration.ownerId !== this.input.enrollment.ownerId ||
        registration.deviceId !== this.input.enrollment.deviceId
      )
        throw new Error("Native host identity mismatch");
      await this.mutate("connect");
      this.requireLive();
      this.executor = new PersonaExecutor({
        identity: {
          ownerId: registration.ownerId,
          deviceId: registration.deviceId,
          revision: registration.revision,
        },
        adapter: this.input.adapter,
        journal: this.input.journal,
        foreground: this.input.foreground,
        now: Date.now,
        resultId: () => globalThis.crypto.randomUUID(),
        signal: this.controller.signal,
        authority: (claim) =>
          this.active?.claimId === claim.claimId && !this.controller.signal.aborted,
        transport: {
          dispatch: async (message) => {
            if (message.action !== "receipt")
              throw new Error("Runner accepts receipt transport only");
            return { action: "receipt", data: await this.mutate("receipt", message.receipt) };
          },
        },
      });
      await this.executor.recover();
      this.requireLive();
      this.screen = this.input.screen
        ? new ScreenTransport({
            authorize: this.input.screen.authorize,
            sink: this.input.screen.sink,
            maxBytes: this.input.screen.maxBytes,
            maxFrames: this.input.screen.maxFrames,
          })
        : new ScreenTransport({ authorize: () => false, sink: async () => {} });
      if (this.input.calls) {
        const register = this.input.calls.register ?? {};
        await this.mutate("calls.register", {
          ringing: register.ringing === true,
          voice: register.voice === true,
          notifications: register.notifications !== false,
        });
        this.requireLive();
        // Route the call consumer through the nativeToken-augmented client, never the raw session.
        const callClient: NativeHostClient = {
          personaQuery: (_module, operation, input = {}) =>
            this.query(operation, input as Record<string, PersonaJson>),
          personaMutate: (_module, operation, input = {}) =>
            this.mutate(operation, input as Record<string, PersonaJson>),
        };
        this.calls = new NativeCallConsumer({
          client: callClient,
          system: this.input.calls.system,
          clock: { now: Date.now },
          onVoiceStart: this.input.calls.onVoiceStart,
          onVoiceStop: this.input.calls.onVoiceStop,
        });
      }
    } catch (error) {
      await this.stop();
      throw error;
    }
  }
  private abort = () => {
    this.controller.abort();
    this.executor?.dispose();
  };
  private endSession = () => {
    void this.stop();
  };
  private requireLive() {
    if (this.controller.signal.aborted || this.input.signal.aborted)
      throw new Error("Native session ended");
  }
  private async confirmNext(): Promise<void> {
    if (!this.input.foreground()) return;
    const next = await this.mutate("nextConfirmation");
    if (next === null) return;
    const confirmation = DeviceToolConfirmationSchema.omit({ allow: true }).parse(next);
    const view = requestView.parse(await this.query("get", { id: confirmation.requestId }));
    if (view.state !== "pending") return;
    const allow = await this.input.confirm(view.claim.call);
    if (!this.controller.signal.aborted && this.input.foreground())
      await this.mutate("confirm", { ...confirmation, allow, foreground: true });
  }
  /** Poll even during native execution so cancellation and logout revoke OS authorization waits. */
  async tick(): Promise<void> {
    if (this.polling || this.controller.signal.aborted || !this.executor) return;
    this.polling = true;
    try {
      // Urgent-call consumption is independent of the claim loop; a signal RPC
      // failure is reported without tearing down the device executor.
      if (this.calls) {
        try {
          await this.calls.tick();
        } catch (error) {
          this.input.onError(error);
        }
      }
      if (this.active) {
        const view = requestView.parse(await this.query("get", { id: this.active.requestId }));
        if (
          view.state !== "executing" ||
          JSON.stringify(view.claim) !== JSON.stringify(this.active) ||
          this.active.deadline <= Date.now()
        )
          this.executor.cancel(this.active);
        return;
      }
      const connection = z
        .object({ revision: z.number().int().positive() })
        .parse(await this.mutate("connect"));
      this.requireLive();
      // Only idle executors adopt owner capability revisions; running claims are cancelled above.
      this.executor.input.identity.revision = connection.revision;
      await this.executor.recover();
      await this.confirmNext();
      if (this.controller.signal.aborted) return;
      const raw = await this.mutate("claim");
      if (raw === null) return;
      const claim = NativeHostClaimSchema.parse(raw);
      this.active = claim;
      this.task = this.executor
        .execute(claim)
        .catch(this.input.onError)
        .finally(() => {
          this.active = undefined;
          this.task = undefined;
        });
    } catch (error) {
      this.abort();
      this.input.onError(error);
      throw error;
    } finally {
      this.polling = false;
    }
  }
  whenIdle(): Promise<void> {
    return this.task ?? Promise.resolve();
  }
  stop(): Promise<void> {
    this.abort();
    this.calls?.stop();
    this.calls = undefined;
    this.input.signal.removeEventListener("abort", this.endSession);
    this.stopping ??= this.mutate("disconnect").then(() => undefined, this.input.onError);
    // Native operations can await human interaction; revocation is synchronous, not a join on OS UI.
    return this.stopping;
  }
  /** Bounded screen/control transport; enqueue throws (default-deny) without a bound authorize port. */
  get screenTransport(): ScreenTransport {
    return (
      this.screen ??
      (this.screen = new ScreenTransport({ authorize: () => false, sink: async () => {} }))
    );
  }
  /** The live call consumer, or undefined while calls are not registered for this host. */
  get callConsumer(): NativeCallConsumer | undefined {
    return this.calls;
  }
  /** Upload-cap-aware video attachment plan; explicit unsupported without native estimates. */
  videoAttachmentPlan():
    | { supported: false; reason: "unsupported" | "exceeds_cap" }
    | { supported: true; presets: VideoPreset[] } {
    const estimates = this.input.video?.estimates;
    if (!estimates?.length) return { supported: false, reason: "unsupported" };
    const cap = this.input.video?.cap ?? VIDEO_UPLOAD_CAP;
    const presets = videoPrepCandidates(estimates, cap);
    if (!presets.length) return { supported: false, reason: "exceeds_cap" };
    return { supported: true, presets };
  }
  /** True when a video file of the given size fits under the session upload cap. */
  videoFits(size: number): boolean {
    return videoFits(size, this.input.video?.cap ?? VIDEO_UPLOAD_CAP);
  }
}
