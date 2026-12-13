import { z } from "zod";
import {
  DayReviewInputSchema,
  ReviewSchema,
  ReviewNoteSchema,
  ReviewScheduleSchema,
  MediaMutationSchema,
  EditReviewSchema,
  MediaTimeSchema,
  MediaIdSchema,
  ReviewTodoSchema,
  AssistantRhythmMessageSchema,
  type Recording,
  type Review,
  type ReviewNote,
} from "@getpaseo/protocol/personal-media";
import {
  PersonalMediaStore,
  MediaError,
  digest,
  encode,
  readEntity,
  type MediaEntity,
  type PayloadRow,
} from "./store.js";
import { addDays, dayWindow, localInstant } from "./time.js";
import { effect, completedEffect } from "./effects.js";
import type { StoredSegment } from "./recordings.js";
import { weeklyPages, type ReviewTodo, type AssistantRhythmMessage } from "./weekly.js";

export interface ReviewLine {
  recordingId: string;
  sequence: number;
  text: string;
  from?: string;
  to?: string;
  speakerId?: string;
  speakerName?: string;
}
export interface ReviewPorts {
  todos?(input: {
    ownerId: string;
    from: string;
    to: string;
    timezone: string;
  }): Promise<ReviewTodo[]>;
  assistantMessages?(input: {
    ownerId: string;
    from: string;
    to: string;
    timezone: string;
  }): Promise<AssistantRhythmMessage[]>;
  summarize(input: {
    ownerId: string;
    key: string;
    kind: "day" | "week";
    lines: ReviewLine[];
  }): Promise<ReviewNote>;
  weekSources?: {
    id: string;
    collect(input: {
      ownerId: string;
      from: string;
      to: string;
      timezone: string;
    }): Promise<ReviewLine[]>;
  }[];
  confirmAction(input: {
    ownerId: string;
    title: string;
    key: string;
  }): Promise<{ receiptId: string }>;
  schedule(input: {
    ownerId: string;
    from: string;
    to: string;
    reviewId: string;
    key: string;
  }): Promise<{ receiptId: string }>;
  cancelSchedule?(input: { ownerId: string; receiptId: string; key: string }): Promise<void>;
  voice(input: { ownerId: string; text: string; key: string }): Promise<{ receiptId: string }>;
}
export interface Schedule extends MediaEntity {
  from: string;
  to: string;
  reviewId: string;
  state: "claiming" | "ready" | "unknown";
  receiptId?: string;
  error?: string;
}
export class ReviewService {
  constructor(
    readonly store: PersonalMediaStore,
    readonly ports: ReviewPorts,
  ) {}
  get(ownerId: string, id: string): Review {
    return this.store.get("review", ownerId, id);
  }
  list(input: { ownerId: string; limit?: number; offset?: number }): Review[] {
    return this.store.list("review", input);
  }
  update(raw: z.input<typeof EditReviewSchema>): Review {
    const input = EditReviewSchema.parse(raw);
    return this.store.mutate<Review>("review", input, (r) => {
      if (r.state !== "ready") throw new MediaError("SOURCE_CHANGED");
      return { ...r, summary: input.summary };
    });
  }
  private snapshot(ownerId: string, from: string, to: string) {
    return this.store.database.read((sql) => {
      const rows = sql.all<PayloadRow>(
        "SELECT payload FROM personal_media_entities WHERE owner_id=? AND kind='recording' AND deleted=0 ORDER BY id LIMIT 1001",
        ownerId,
      );
      if (rows.length > 1000) throw new MediaError("SOURCE_LIMIT");
      const lines: ReviewLine[] = [];
      for (const row of rows) {
        const recording = JSON.parse(row.payload) as Recording;
        const start = Date.parse(recording.startedAt);
        if (start >= Date.parse(to) || start + 172800000 < Date.parse(from)) continue;
        const segments = sql.all<{ payload: string; ack: string }>(
          "SELECT payload,ack FROM personal_media_segments WHERE owner_id=? AND recording_id=? ORDER BY sequence LIMIT 5001",
          ownerId,
          recording.id,
        );
        if (segments.length > 5000) throw new MediaError("SOURCE_LIMIT");
        for (const segmentRow of segments) {
          const { segment } = {
            segment: JSON.parse(segmentRow.payload),
          } as StoredSegment;
          const a = start + segment.startMs,
            b = start + segment.endMs;
          if (a >= Date.parse(to) || b <= Date.parse(from)) continue;
          const final = recording.finalLines.find((l) => l.sequence === segment.sequence);
          const speakerId = recording.state === "final" ? final?.speakerId : segment.speakerId;
          lines.push({
            recordingId: recording.id,
            sequence: segment.sequence,
            text: recording.state === "final" ? (final?.text ?? "") : (segment.text ?? ""),
            speakerId,
            speakerName: recording.speakers.find((s) => s.id === speakerId)?.name,
            from: new Date(Math.max(a, Date.parse(from))).toISOString(),
            to: new Date(Math.min(b, Date.parse(to))).toISOString(),
          });
          if (lines.length > 5000) throw new MediaError("SOURCE_LIMIT");
        }
      }
      return { lines, fingerprint: digest(lines) };
    });
  }
  private ensureSource(ownerId: string, from: string, to: string, fingerprint: string) {
    if (this.snapshot(ownerId, from, to).fingerprint !== fingerprint)
      throw new MediaError("SOURCE_CHANGED");
  }
  private save(
    input: z.infer<typeof DayReviewInputSchema>,
    kind: "day" | "week",
    from: string,
    to: string,
    fingerprint: string,
    blocks: Review["blocks"],
    sources: Review["sources"],
    lines: ReviewLine[],
    variant = "",
    extra: Pick<Review, "pages" | "digests"> & { fingerprint?: string; summary?: string } = {},
  ) {
    return this.store.database.write((sql) => {
      this.ensureSource(input.ownerId, from, to, fingerprint);
      const id = `${kind}:${digest([input.date, input.timezone, variant])}`;
      const row = sql.get<PayloadRow>(
        "SELECT payload FROM personal_media_entities WHERE owner_id=? AND kind='review' AND id=?",
        input.ownerId,
        id,
      );
      const prior = row ? (JSON.parse(row.payload) as Review) : undefined;
      if (prior?.deleted) throw new MediaError("DELETED");
      if (extra.fingerprint && prior?.state === "ready" && prior.fingerprint === extra.fingerprint)
        return prior;
      const gaps: Review["gaps"] = [];
      let cursor = Date.parse(from);
      for (const line of [...lines]
        .filter((l) => l.text.trim() && l.from && l.to)
        .sort((a, b) => Date.parse(a.from!) - Date.parse(b.from!))) {
        const start = Date.parse(line.from!),
          end = Date.parse(line.to!);
        if (start > cursor)
          gaps.push({
            from: new Date(cursor).toISOString(),
            to: new Date(start).toISOString(),
          });
        cursor = Math.max(cursor, end);
      }
      if (cursor < Date.parse(to)) gaps.push({ from: new Date(cursor).toISOString(), to });
      const titles = [...new Set(blocks.flatMap((b) => b.note.actions))].slice(0, 100);
      const actions = titles.map((title) => {
        const actionId = digest(title);
        return (
          prior?.actions.find((a) => a.id === actionId) ?? {
            id: actionId,
            title,
            status: "proposed" as const,
          }
        );
      });
      const review = ReviewSchema.parse({
        ownerId: input.ownerId,
        id,
        deleted: false,
        revision: (prior?.revision ?? 0) + 1,
        updatedAt: this.store.now(),
        kind,
        date: input.date,
        timezone: input.timezone,
        from,
        to,
        fingerprint,
        state: "ready",
        blocks,
        summary: blocks.map((b) => b.note.summary).join("\n"),
        gaps,
        sources,
        actions,
        ...extra,
      });
      for (const block of blocks)
        sql.run(
          "INSERT INTO personal_media_blocks VALUES(?,?,?,?) ON CONFLICT(owner_id,key) DO UPDATE SET signature=excluded.signature,payload=excluded.payload",
          input.ownerId,
          block.key,
          block.signature,
          encode(block.note),
        );
      return this.store.put(sql, "review", review);
    });
  }
  async day(raw: z.input<typeof DayReviewInputSchema>): Promise<Review> {
    const input = DayReviewInputSchema.parse(raw);
    const { from, to } = dayWindow(input.date, input.timezone);
    const snapshot = this.snapshot(input.ownerId, from, to);
    const blocks: Review["blocks"] = [];
    for (let hour = Date.parse(from); hour < Date.parse(to); hour += 3600000) {
      const lines = snapshot.lines.filter(
        (l) => Date.parse(l.from!) < hour + 3600000 && Date.parse(l.to!) > hour,
      );
      if (!lines.length) continue;
      const key = `day:${digest([input.timezone, hour])}`,
        signature = digest(lines);
      const cached = this.store.database.read((sql) =>
        sql.get<{ signature: string; payload: string }>(
          "SELECT signature,payload FROM personal_media_blocks WHERE owner_id=? AND key=?",
          input.ownerId,
          key,
        ),
      );
      const note =
        cached?.signature === signature
          ? ReviewNoteSchema.parse(JSON.parse(cached.payload))
          : ReviewNoteSchema.parse(
              await this.ports.summarize({
                ownerId: input.ownerId,
                key: `${key}:${signature}`,
                kind: "day",
                lines,
              }),
            );
      if (
        note.citations.some(
          (c) => !lines.some((l) => l.recordingId === c.recordingId && l.sequence === c.sequence),
        )
      )
        throw new MediaError("BAD_CITATION");
      blocks.push({ key, signature, note });
      this.ensureSource(input.ownerId, from, to, snapshot.fingerprint);
    }
    return this.save(
      input,
      "day",
      from,
      to,
      snapshot.fingerprint,
      blocks,
      [{ id: "recordings", status: "ok" }],
      snapshot.lines,
    );
  }
  private validateSources(sourceIds: string[], catalog: NonNullable<ReviewPorts["weekSources"]>) {
    if (
      catalog.length > 97 ||
      new Set(catalog.map((s) => s.id)).size !== catalog.length ||
      catalog.some((s) => ["recordings", "digests", "narrative"].includes(s.id)) ||
      new Set(sourceIds).size !== sourceIds.length
    )
      throw new MediaError("BAD_SOURCE_CATALOG");
    if (sourceIds.some((id) => id !== "recordings" && !catalog.some((s) => s.id === id)))
      throw new MediaError("UNKNOWN_SOURCE");
  }
  private selectedRecordings(sourceIds: string[], recordingLines: ReviewLine[]) {
    const selected = sourceIds.includes("recordings");
    const sources: Review["sources"] = [{ id: "recordings", status: selected ? "ok" : "off" }];
    return { sources, lines: selected ? [...recordingLines] : [] };
  }
  async week(raw: z.input<typeof DayReviewInputSchema> & { sourceIds: string[] }): Promise<Review> {
    const input = DayReviewInputSchema.extend({
      sourceIds: z.array(z.string().min(1).max(200)).max(100),
    }).parse(raw);
    const variant = digest([...input.sourceIds].sort());
    this.store.database.read((sql) => {
      const row = sql.get<PayloadRow>(
        "SELECT payload FROM personal_media_entities WHERE owner_id=? AND kind='review' AND id=?",
        input.ownerId,
        `week:${digest([input.date, input.timezone, variant])}`,
      );
      if (row && (JSON.parse(row.payload) as Review).deleted) throw new MediaError("DELETED");
    });
    const from = dayWindow(input.date, input.timezone).from,
      to = dayWindow(addDays(input.date, 6), input.timezone).to;
    const snapshot = this.snapshot(input.ownerId, from, to);
    const { sources, lines } = this.selectedRecordings(input.sourceIds, snapshot.lines);
    let todos: ReviewTodo[] = [],
      messages: AssistantRhythmMessage[] = [];
    const typedChecks: (() => Promise<void>)[] = [];
    const range = { ownerId: input.ownerId, from, to, timezone: input.timezone };
    const typedSources: NonNullable<ReviewPorts["weekSources"]> = [];
    if (this.ports.todos)
      typedSources.push({
        id: "todos",
        collect: async () => {
          const collect = async () =>
            z
              .array(ReviewTodoSchema)
              .max(5000)
              .parse(await this.ports.todos!(range))
              .sort((a, b) => a.id.localeCompare(b.id));
          todos = await collect();
          if (new Set(todos.map((t) => t.id)).size !== todos.length)
            throw new MediaError("BAD_SOURCE_DATA");
          const signature = digest(todos);
          typedChecks.push(async () => {
            if (digest(await collect()) !== signature) throw new MediaError("SOURCE_CHANGED");
          });
          return [];
        },
      });
    if (this.ports.assistantMessages)
      typedSources.push({
        id: "assistant",
        collect: async () => {
          const collect = async () =>
            z
              .array(AssistantRhythmMessageSchema)
              .max(5000)
              .parse(await this.ports.assistantMessages!(range))
              .sort((a, b) => a.id.localeCompare(b.id));
          messages = await collect();
          if (new Set(messages.map((m) => m.id)).size !== messages.length)
            throw new MediaError("BAD_SOURCE_DATA");
          const signature = digest(messages);
          typedChecks.push(async () => {
            if (digest(await collect()) !== signature) throw new MediaError("SOURCE_CHANGED");
          });
          return [];
        },
      });
    const catalog = [...(this.ports.weekSources ?? []), ...typedSources];
    const sourceChecks: (() => Promise<void>)[] = [];
    this.validateSources(input.sourceIds, catalog);
    for (const source of catalog) {
      if (!input.sourceIds.includes(source.id)) {
        sources.push({ id: source.id, status: "off" });
        continue;
      }
      try {
        const parse = (sourceData: unknown) =>
          z
            .array(
              z
                .object({
                  recordingId: MediaIdSchema,
                  sequence: z.number().int().nonnegative(),
                  text: z.string().max(20000),
                  from: MediaTimeSchema.optional(),
                  to: MediaTimeSchema.optional(),
                  speakerId: MediaIdSchema.optional(),
                  speakerName: z.string().max(300).optional(),
                })
                .refine(
                  (l) =>
                    (l.from === undefined) === (l.to === undefined) &&
                    (!l.from || Date.parse(l.to!) > Date.parse(l.from)),
                  { message: "Source times must be paired and increasing" },
                ),
            )
            .max(5000)
            .parse(sourceData)
            .filter(
              (l) =>
                !l.from ||
                (Date.parse(l.from) < Date.parse(to) && Date.parse(l.to!) > Date.parse(from)),
            )
            .map((l) => {
              if (l.from) {
                l.from = new Date(Math.max(Date.parse(l.from), Date.parse(from))).toISOString();
                l.to = new Date(Math.min(Date.parse(l.to!), Date.parse(to))).toISOString();
              }
              return l;
            })
            .sort(
              (a, b) =>
                (a.from ?? "").localeCompare(b.from ?? "") ||
                a.recordingId.localeCompare(b.recordingId) ||
                a.sequence - b.sequence,
            );
        const collected = parse(await source.collect(range));
        if (!typedSources.includes(source))
          sourceChecks.push(async () => {
            if (digest(parse(await source.collect(range))) !== digest(collected))
              throw new MediaError("SOURCE_CHANGED");
          });
        if (lines.length + collected.length > 5000) throw new MediaError("SOURCE_LIMIT");
        lines.push(...collected);
        sources.push({ id: source.id, status: "ok" });
      } catch (error) {
        if (source.id === "todos") todos = [];
        if (source.id === "assistant") messages = [];
        sources.push({
          id: source.id,
          status: "failed",
          detail: String(error instanceof Error ? error.message : error).slice(0, 2000),
        });
      }
    }
    const digests: NonNullable<Review["digests"]> = [];
    const cachedBlocks: Review["blocks"] = [];
    const modelFailures = new Map<string, string>();
    const cachedNote = async (
      key: string,
      signature: string,
      sourceLines: ReviewLine[],
      kind: "day" | "week",
    ) => {
      const row = this.store.database.read((sql) =>
        sql.get<{ signature: string; payload: string }>(
          "SELECT signature,payload FROM personal_media_blocks WHERE owner_id=? AND key=?",
          input.ownerId,
          key,
        ),
      );
      let result: unknown;
      if (row?.signature === signature) result = JSON.parse(row.payload);
      else {
        try {
          result = await this.ports.summarize({
            ownerId: input.ownerId,
            key: `${key}:${signature}`,
            kind,
            lines: sourceLines,
          });
        } catch (error) {
          modelFailures.set(
            kind === "day" ? "digests" : "narrative",
            String(error instanceof Error ? error.message : error).slice(0, 2000),
          );
          return undefined;
        }
      }
      const note = ReviewNoteSchema.parse(result);
      if (
        note.citations.some(
          (c) =>
            !sourceLines.some((l) => l.recordingId === c.recordingId && l.sequence === c.sequence),
        )
      )
        throw new MediaError("BAD_CITATION");
      cachedBlocks.push({ key, signature, note });
      return note;
    };
    for (let i = 0; i < 7; i++) {
      const date = addDays(input.date, i),
        day = dayWindow(date, input.timezone);
      const dayLines = lines.filter((l) =>
        l.from
          ? Date.parse(l.from) < Date.parse(day.to) && Date.parse(l.to!) > Date.parse(day.from)
          : i === 0,
      );
      if (!dayLines.length) continue;
      const signature = digest([dayLines, sources]),
        key = `week-day:${digest([date, input.timezone, variant])}`;
      const note = await cachedNote(key, signature, dayLines, "day");
      if (note) digests.push({ date, signature, note });
    }
    const pages = weeklyPages(input.date, input.timezone, todos, messages);
    const signature = digest([digests, pages, sources]);
    const narrativeLines = digests.map((d) => ({
      recordingId: `digest:${d.date}`,
      sequence: 0,
      text: d.note.summary,
    }));
    const narrative = (narrativeLines.length
      ? await cachedNote(
          `week-narrative:${digest([input.date, input.timezone, variant])}`,
          signature,
          narrativeLines,
          "week",
        )
      : undefined) ?? {
      summary: `Completed: ${pages[0]!.measures!.completed}; created: ${pages[0]!.measures!.created}; Assistant messages: ${pages[0]!.measures!.messages}`,
      citations: [],
      actions: [],
    };
    for (const [id, detail] of modelFailures) sources.push({ id, detail, status: "failed" });
    for (const check of [...sourceChecks, ...typedChecks]) await check();
    const blocks = cachedBlocks;
    return this.save(
      input,
      "week",
      from,
      to,
      snapshot.fingerprint,
      blocks,
      sources,
      lines,
      variant,
      {
        pages,
        digests,
        summary: narrative.summary,
        fingerprint: digest([signature, [...modelFailures]]),
      },
    );
  }
  async confirmAction(
    raw: z.input<typeof MediaMutationSchema> & { actionId: string },
  ): Promise<Review> {
    const input = MediaMutationSchema.extend({
      actionId: z.string().min(1).max(200),
    }).parse(raw);
    let review = this.get(input.ownerId, input.id);
    const action = review.actions.find((a) => a.id === input.actionId);
    if (!action) throw new MediaError("NOT_FOUND");
    if (action.status === "confirmed") return review;
    const key = `review-action:${digest([input.ownerId, input.id, input.actionId])}`;
    const completed = completedEffect(
      this.store,
      input.ownerId,
      "review.action",
      key,
      { title: action.title },
      z.object({ receiptId: MediaIdSchema }),
    );
    if (completed)
      return this.store.mutate<Review>("review", input, (r) => {
        if (r.state !== "ready") throw new MediaError("SOURCE_CHANGED");
        return {
          ...r,
          actions: r.actions.map((a) =>
            a.id === input.actionId
              ? { ...a, status: "confirmed", receiptId: completed.receiptId }
              : a,
          ),
        };
      });
    if (action.status === "claiming") throw new MediaError("EFFECT_IN_PROGRESS");
    if (action.status === "unknown") throw new MediaError("EFFECT_UNKNOWN");
    if (review.state !== "ready") throw new MediaError("SOURCE_CHANGED");
    review = this.store.mutate<Review>("review", input, (r) => ({
      ...r,
      actions: r.actions.map((a) => (a.id === input.actionId ? { ...a, status: "claiming" } : a)),
    }));
    try {
      const result = await effect(
        this.store,
        input.ownerId,
        "review.action",
        key,
        { title: action.title },
        () =>
          this.ports.confirmAction({
            ownerId: input.ownerId,
            title: action.title,
            key,
          }),
        () => {
          const current = this.get(input.ownerId, input.id);
          if (current.revision !== review.revision || current.state !== "ready")
            throw new MediaError("SOURCE_CHANGED");
        },
      );
      return this.store.mutate<Review>(
        "review",
        { ...input, expectedRevision: review.revision },
        (r) => {
          if (r.state !== "ready") throw new MediaError("SOURCE_CHANGED");
          return {
            ...r,
            actions: r.actions.map((a) =>
              a.id === input.actionId
                ? { ...a, status: "confirmed", receiptId: result.receiptId }
                : a,
            ),
          };
        },
      );
    } catch (error) {
      const current = this.get(input.ownerId, input.id);
      if (current.revision === review.revision)
        this.store.mutate<Review>(
          "review",
          { ...input, expectedRevision: current.revision },
          (r) => ({
            ...r,
            actions: r.actions.map((a) =>
              a.id === input.actionId ? { ...a, status: "unknown" } : a,
            ),
          }),
        );
      throw error;
    }
  }
  async schedule(raw: z.input<typeof ReviewScheduleSchema>): Promise<Schedule> {
    const input = ReviewScheduleSchema.parse(raw);
    const review = this.get(input.ownerId, input.reviewId);
    if (review.state !== "ready") throw new MediaError("SOURCE_CHANGED");
    const from = localInstant(input.date, input.localTime, input.timezone),
      to = new Date(Date.parse(from) + input.durationMinutes * 60000).toISOString();
    const key = `review-schedule:${digest([input.ownerId, input.id])}`;
    const row = this.store.database.read((sql) =>
      sql.get<PayloadRow>(
        "SELECT payload FROM personal_media_entities WHERE owner_id=? AND kind='schedule' AND id=?",
        input.ownerId,
        input.id,
      ),
    );
    let schedule = row ? (JSON.parse(row.payload) as Schedule) : undefined;
    if (schedule?.deleted) throw new MediaError("DELETED");
    if (
      schedule &&
      (schedule.from !== from || schedule.to !== to || schedule.reviewId !== review.id)
    )
      throw new MediaError("KEY_CONFLICT");
    if (!schedule)
      schedule = this.store.database.write((sql) => {
        const overlaps = sql.get(
          "SELECT id FROM personal_media_entities WHERE owner_id=? AND kind='schedule' AND deleted=0 AND json_extract(payload,'$.from')<? AND json_extract(payload,'$.to')>?",
          input.ownerId,
          to,
          from,
        );
        if (overlaps) throw new MediaError("SCHEDULE_CONFLICT");
        return this.store.put<Schedule>(sql, "schedule", {
          ownerId: input.ownerId,
          id: input.id,
          revision: 1,
          deleted: false,
          updatedAt: this.store.now(),
          from,
          to,
          reviewId: review.id,
          state: "claiming",
        });
      });
    try {
      const receipt = await effect(
        this.store,
        input.ownerId,
        "review.schedule",
        key,
        { from, to, reviewId: review.id },
        async () => {
          const result = await this.ports.schedule({
            ownerId: input.ownerId,
            from,
            to,
            reviewId: review.id,
            key,
          });
          try {
            this.getSchedule(input.ownerId, input.id);
            const current = this.get(input.ownerId, review.id);
            if (current.state !== "ready" || current.revision !== review.revision)
              throw new MediaError("SOURCE_CHANGED");
          } catch {
            try {
              if (!this.ports.cancelSchedule) throw new MediaError("CANCEL_ADAPTER_REQUIRED");
              await this.ports.cancelSchedule({
                ownerId: input.ownerId,
                receiptId: result.receiptId,
                key: `${key}:late`,
              });
            } catch (error) {
              this.store.database.write((sql) => {
                const current = readEntity<Schedule>(
                  sql,
                  "schedule",
                  input.ownerId,
                  input.id,
                  true,
                );
                this.store.put(sql, "schedule", {
                  ...current,
                  state: "unknown",
                  receiptId: result.receiptId,
                  error: `Cancellation uncertain: ${String(
                    error instanceof Error ? error.message : error,
                  ).slice(0, 1900)}`,
                  revision: current.revision + 1,
                  updatedAt: this.store.now(),
                });
              });
            }
          }
          return result;
        },
        () => {
          this.getSchedule(input.ownerId, input.id);
          const current = this.get(input.ownerId, review.id);
          if (current.state !== "ready" || current.revision !== review.revision)
            throw new MediaError("SOURCE_CHANGED");
        },
      );
      if (schedule.state === "ready") return schedule;
      return this.store.mutate<Schedule>(
        "schedule",
        {
          ownerId: input.ownerId,
          id: input.id,
          expectedRevision: schedule.revision,
        },
        (s) => ({ ...s, state: "ready", receiptId: receipt.receiptId }),
      );
    } catch (error) {
      if (!(error instanceof MediaError && error.code === "EFFECT_IN_PROGRESS")) {
        const current = this.store.database.read((sql) =>
          readEntity<Schedule>(sql, "schedule", input.ownerId, input.id, true),
        );
        if (!current.deleted && current.revision === schedule.revision)
          this.store.mutate<Schedule>(
            "schedule",
            {
              ownerId: input.ownerId,
              id: input.id,
              expectedRevision: schedule.revision,
            },
            (s) => ({ ...s, state: "unknown" }),
          );
      }
      throw error;
    }
  }
  async voice(raw: z.input<typeof MediaMutationSchema>) {
    const input = MediaMutationSchema.parse(raw),
      review = this.get(input.ownerId, input.id);
    if (review.state !== "ready" || review.revision !== input.expectedRevision)
      throw new MediaError("REVISION_CONFLICT");
    const key = `review-voice:${digest([input.ownerId, input.id, review.revision])}`;
    return effect(
      this.store,
      input.ownerId,
      "review.voice",
      key,
      { revision: review.revision },
      () => this.ports.voice({ ownerId: input.ownerId, text: review.summary, key }),
      () => {
        const current = this.get(input.ownerId, input.id);
        if (current.state !== "ready" || current.revision !== review.revision)
          throw new MediaError("SOURCE_CHANGED");
      },
    );
  }
  getSchedule(ownerId: string, id: string): Schedule {
    return this.store.get("schedule", ownerId, id);
  }
  listSchedules(input: { ownerId: string; limit?: number; offset?: number }): Schedule[] {
    return this.store.list("schedule", input);
  }
  async deleteSchedule(raw: z.input<typeof MediaMutationSchema>): Promise<Schedule> {
    const input = MediaMutationSchema.parse(raw),
      schedule = this.getSchedule(input.ownerId, input.id);
    if (schedule.receiptId && !this.ports.cancelSchedule)
      throw new MediaError("CANCEL_ADAPTER_REQUIRED");
    const deleted = this.store.mutate<Schedule>("schedule", input, (s) => ({
      ...s,
      deleted: true,
    }));
    if (schedule.receiptId) {
      const key = `schedule-cancel:${digest([input.ownerId, input.id])}`;
      await effect(
        this.store,
        input.ownerId,
        "review.schedule_cancel",
        key,
        { receiptId: schedule.receiptId },
        async () => {
          await this.ports.cancelSchedule!({
            ownerId: input.ownerId,
            receiptId: schedule.receiptId!,
            key,
          });
          return { receiptId: schedule.receiptId };
        },
      );
    }
    return deleted;
  }
  delete(raw: z.input<typeof MediaMutationSchema>) {
    return this.store.mutate<Review>("review", raw, (r, sql) => {
      sql.run("DELETE FROM personal_media_blocks WHERE owner_id=?", r.ownerId);
      sql.run(
        "UPDATE personal_media_changes SET deleted=1,payload=? WHERE owner_id=? AND kind='review' AND entity_id=?",
        encode({
          ownerId: r.ownerId,
          id: r.id,
          revision: r.revision + 1,
          deleted: true,
          updatedAt: this.store.now(),
        }),
        r.ownerId,
        r.id,
      );
      return {
        ...r,
        deleted: true,
        summary: "",
        blocks: [],
        actions: [],
        fingerprint: "",
        gaps: [],
        sources: [],
        pages: [],
        digests: [],
      };
    });
  }
}
