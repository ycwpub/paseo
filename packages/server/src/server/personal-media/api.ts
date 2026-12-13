import { z } from "zod";
import {
  PersonalMediaRequests,
  PersonalMediaResponses,
  MediaIdSchema,
  type PersonalMediaMethod,
  type PersonalMediaInput,
  type PersonalMediaOutput,
} from "@getpaseo/protocol/personal-media";
import { RecordingService, type MinutesPort, type TranscriptionPort } from "./recordings.js";
import { ReviewService } from "./reviews.js";
import { UrgentCallService } from "./urgent-calls.js";
import { SubscriptionService } from "./subscriptions.js";
import { MediaError, encode } from "./store.js";
import { reconcileEffect, type EffectReconciliationPort } from "./effects.js";

// The parent supplies this from its authenticated connection, never from request JSON.
export interface PersonalMediaContext {
  ownerId: string;
  principalId?: string;
}
export interface PersonalMediaApiOptions {
  recordings: RecordingService;
  reviews: ReviewService;
  calls: UrgentCallService;
  subscriptions: SubscriptionService;
  transcription?: TranscriptionPort;
  minutes?: MinutesPort;
  reconciliation?: EffectReconciliationPort;
  authorize(
    context: PersonalMediaContext,
    method: PersonalMediaMethod,
    input: unknown,
  ): Promise<boolean> | boolean;
}
type Handlers = {
  [M in PersonalMediaMethod]: (input: z.output<(typeof PersonalMediaRequests)[M]>) => unknown;
};

export class PersonalMediaApi {
  private readonly handlers: Handlers;
  constructor(readonly options: PersonalMediaApiOptions) {
    const { recordings: r, reviews: v, calls: c, subscriptions: s } = options;
    if ([v.store, c.store, s.store].some((store) => store.database !== r.store.database))
      throw new MediaError("DATABASE_MISMATCH");
    this.handlers = {
      "personal_media.recordings.create": (i) => r.create(i),
      "personal_media.recordings.sync_create": (i) => r.syncCreate(i),
      "personal_media.recordings.get": (i) => r.get(i.ownerId, i.id),
      "personal_media.recordings.list": (i) => r.list(i),
      "personal_media.recordings.update": (i) => r.update(i),
      "personal_media.recordings.materials": (i) => r.setMaterials(i),
      "personal_media.recordings.append": (i) => {
        const bytes = Buffer.from(i.bytesBase64, "base64");
        if (bytes.length > 1048576 || bytes.toString("base64") !== i.bytesBase64)
          throw new MediaError("BAD_MEDIA_SIZE");
        return r.append({ ...i, bytes });
      },
      "personal_media.recordings.segments": (i) => r.segments(i.ownerId, i.id, i.limit, i.offset),
      "personal_media.recordings.read": (i) => r.read(i),
      "personal_media.recordings.control": (i) => r.control(i),
      "personal_media.recordings.sync_control": (i) => r.syncControl(i),
      "personal_media.recordings.bookmark": (i) => r.bookmark(i),
      "personal_media.recordings.finalize": (i) => r.finalize(i),
      "personal_media.recordings.edit_transcript": (i) => r.editTranscript(i),
      "personal_media.recordings.transcribe": (i) => {
        this.revision(i);
        if (!options.transcription) throw new MediaError("TRANSCRIPTION_ADAPTER_REQUIRED");
        return r.transcribe(i.ownerId, i.id, options.transcription);
      },
      "personal_media.recordings.delete": (i) => r.delete(i),
      "personal_media.minutes.save": (i) => r.saveMinutes(i),
      "personal_media.minutes.list": (i) => r.listMinutes(i.ownerId, i.id, i.limit, i.offset),
      "personal_media.minutes.generate": (i) => {
        this.revision(i);
        if (!options.minutes) throw new MediaError("MINUTES_ADAPTER_REQUIRED");
        return r.generateMinutes(i.ownerId, i.id, options.minutes);
      },
      "personal_media.sync": (i) => r.store.sync(i),
      "personal_media.health": (i) => r.store.effectHealth(i),
      "personal_media.effects.reconcile": (i) => {
        if (!options.reconciliation) throw new MediaError("RECONCILIATION_ADAPTER_REQUIRED");
        return reconcileEffect(r.store, i, options.reconciliation);
      },
      "personal_media.reviews.get": (i) => v.get(i.ownerId, i.id),
      "personal_media.reviews.list": (i) => v.list(i),
      "personal_media.reviews.day": (i) => v.day(i),
      "personal_media.reviews.week": (i) => v.week(i),
      "personal_media.reviews.update": (i) => v.update(i),
      "personal_media.reviews.delete": (i) => v.delete(i),
      "personal_media.reviews.confirm_action": (i) => v.confirmAction(i),
      "personal_media.reviews.voice": (i) => v.voice(i),
      "personal_media.reviews.schedule": (i) => v.schedule(i),
      "personal_media.schedules.create": (i) => v.schedule(i),
      "personal_media.schedules.get": (i) => v.getSchedule(i.ownerId, i.id),
      "personal_media.schedules.list": (i) => v.listSchedules(i),
      "personal_media.schedules.delete": (i) => v.deleteSchedule(i),
      "personal_media.rules.create": (i) => c.createRule(i),
      "personal_media.rules.get": (i) => c.getRule(i.ownerId, i.id),
      "personal_media.rules.list": (i) => c.listRules(i),
      "personal_media.rules.update": (i) => c.updateRule(i),
      "personal_media.rules.delete": (i) => c.deleteRule(i),
      "personal_media.calls.create": (i) => c.create(i),
      "personal_media.calls.get": (i) => c.get(i.ownerId, i.id),
      "personal_media.calls.list": (i) => c.list(i),
      "personal_media.calls.dispatch": (i) => c.dispatch(i.ownerId, i.id),
      "personal_media.calls.event": (i) => c.event(i),
      "personal_media.calls.reconcile": (i) => c.reconcile(i),
      "personal_media.calls.pickup": (i) => c.pickup(i),
      "personal_media.calls.cancel": (i) => c.cancel(i),
      "personal_media.calls.delete": (i) => c.delete(i),
      "personal_media.subscriptions.create": (i) => s.create(i),
      "personal_media.subscriptions.get": (i) => s.get(i.ownerId, i.id),
      "personal_media.subscriptions.list": (i) => s.list(i),
      "personal_media.subscriptions.update": (i) => s.update(i),
      "personal_media.subscriptions.delete": (i) => s.delete(i),
      "personal_media.subscriptions.poll": (i) => s.poll(i.ownerId, i.id),
      "personal_media.subscriptions.push": (i) => s.push(i),
      "personal_media.subscriptions.items": (i) => s.items(i.ownerId, i.id, i.limit, i.offset),
      "personal_media.subscriptions.groups": (i) => s.groups(i.ownerId, i.id, i.limit, i.offset),
      "personal_media.subscriptions.item_state": (i) => s.setItemState(i),
      "personal_media.subscriptions.destination_health": (i) =>
        s.destinationHealth(i.ownerId, i.id, i.limit, i.offset),
      "personal_media.subscriptions.deliver": (i) => s.deliver(i.ownerId, i.id, i.limit),
      "personal_media.subscriptions.recover_poll": (i) => s.recoverPoll(i),
      "personal_media.subscriptions.delivery_health": (i) =>
        s.deliveryHealth(i.ownerId, i.id, i.limit, i.offset),
      "personal_media.subscriptions.reconcile_deliveries": (i) =>
        s.reconcileDeliveries(i.ownerId, i.id, i.limit),
    };
  }
  private revision(input: { ownerId: string; id: string; expectedRevision: number }) {
    if (this.options.recordings.get(input.ownerId, input.id).revision !== input.expectedRevision)
      throw new MediaError("REVISION_CONFLICT");
  }
  async dispatch(context: PersonalMediaContext, method: string, raw: unknown): Promise<unknown> {
    if (!Object.hasOwn(PersonalMediaRequests, method)) throw new MediaError("UNKNOWN_METHOD");
    const name = method as PersonalMediaMethod;
    MediaIdSchema.parse(context.ownerId);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new MediaError("BAD_REQUEST");
    const request = raw as Record<string, unknown>;
    if (request.ownerId !== undefined && request.ownerId !== context.ownerId)
      throw new MediaError("FORBIDDEN");
    encode(request);
    const input = PersonalMediaRequests[name].parse({
      ...request,
      ownerId: context.ownerId,
    });
    if (!(await this.options.authorize(context, name, input))) throw new MediaError("FORBIDDEN");
    const result = await (this.handlers[name] as (input: unknown) => unknown)(input);
    encode(result);
    return PersonalMediaResponses[name].parse(result);
  }
  async request<M extends PersonalMediaMethod>(
    context: PersonalMediaContext,
    method: M,
    input: PersonalMediaInput<M>,
  ): Promise<PersonalMediaOutput<M>> {
    return (await this.dispatch(context, method, input)) as PersonalMediaOutput<M>;
  }
}
