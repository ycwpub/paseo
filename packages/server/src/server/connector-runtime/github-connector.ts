import { createHash } from "node:crypto";
import { z } from "zod";
import type { ConnectorAdapter } from "./connector-service.js";
import { connectorSettlement, connectorSourceTriage } from "./classification.js";

const Notification = z.object({
  id: z.string(),
  updated_at: z.string().datetime(),
  reason: z.string(),
  unread: z.boolean().optional(),
  subject: z.object({ title: z.string(), type: z.string(), url: z.url().nullable() }),
  repository: z.object({ full_name: z.string() }),
});
const ConversationEntry = z
  .object({
    id: z.union([z.string(), z.number()]),
    body: z.string().nullable().optional(),
    state: z.string().optional(),
    user: z.object({ login: z.string(), type: z.string().optional() }).optional(),
    created_at: z.string().optional(),
    submitted_at: z.string().optional(),
  })
  .passthrough();
const Subject = z
  .object({
    body: z.string().nullable().optional(),
    html_url: z.url().optional(),
    state: z.string().optional(),
    merged: z.boolean().optional(),
    merged_at: z.string().nullable().optional(),
    requested_reviewers: z.array(z.object({ login: z.string() })).optional(),
    requested_teams: z.array(z.unknown()).optional(),
    user: z.object({ login: z.string(), type: z.string().optional() }).optional(),
  })
  .passthrough();
function settlementOf(
  notification: z.infer<typeof Notification>,
  subject: z.infer<typeof Subject>,
  account: string,
) {
  let settlement: string | null = null;
  if (subject.merged || subject.merged_at) settlement = "merged";
  else if (subject.state === "closed") settlement = "closed";
  else if (notification.unread === false) settlement = "read";
  else if (
    notification.reason === "review_requested" &&
    subject.requested_reviewers &&
    subject.requested_teams &&
    !subject.requested_teams.length &&
    !subject.requested_reviewers.some(
      (person) => person.login.toLowerCase() === account.toLowerCase(),
    )
  )
    settlement = "request_withdrawn";
  return settlement;
}
function tierOf(
  reason: string,
  subject: z.infer<typeof Subject>,
  moves: z.infer<typeof ConversationEntry>[],
) {
  const latest = [...moves]
    .sort((a, b) =>
      (a.submitted_at ?? a.created_at ?? "").localeCompare(b.submitted_at ?? b.created_at ?? ""),
    )
    .at(-1);
  const isBot = (user: { login: string; type?: string } | undefined) =>
    user?.type === "Bot" || Boolean(user?.login.endsWith("[bot]"));
  let tier = "noise";
  switch (reason) {
    case "review_requested":
      tier = isBot(subject.user) ? "fyi" : "needs_you";
      break;
    case "mention":
      tier = isBot(latest?.user ?? subject.user) ? "fyi" : "needs_you";
      break;
    case "assign":
      tier = "needs_you";
      break;
    case "team_mention":
    case "ci_activity":
      tier = "fyi";
      break;
    case "author":
      tier = "model";
      if (latest?.state === "CHANGES_REQUESTED") tier = "needs_you";
      if (isBot(latest?.user) || latest?.state === "APPROVED") tier = "fyi";
      break;
  }
  return tier;
}
export function githubDisposition(
  notification: z.infer<typeof Notification>,
  subject: z.infer<typeof Subject>,
  account: string,
  moves: z.infer<typeof ConversationEntry>[] = [],
) {
  const settlement = settlementOf(notification, subject, account);
  const tier = tierOf(notification.reason, subject, moves);
  return { settlement, triage: { tier: settlement ? "fyi" : tier, reason: notification.reason } };
}
const Cursor = z.object({
  since: z.string().datetime().nullable(),
  page: z.number().int().positive(),
  high: z.string().datetime().nullable(),
});
export function createGitHubConnector(options: {
  id: string;
  account: string;
  token: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}): ConnectorAdapter {
  const base = new URL(options.baseUrl ?? "https://api.github.com");
  const request = async (url: URL, signal?: AbortSignal) => {
    if (
      url.origin !== base.origin ||
      !url.pathname.startsWith(base.pathname.replace(/\/$/, "") + "/")
    )
      throw new Error("GitHub source URL escaped its API origin");
    const response = await (options.fetch ?? fetch)(url, {
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
        : AbortSignal.timeout(15000),
      redirect: "error",
      headers: {
        Authorization: `Bearer ${options.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
    if (!response.ok)
      throw new Error(
        `GitHub HTTP ${response.status}; retry-after=${response.headers.get("retry-after") ?? "none"}`,
      );
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (reader)
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          size += next.value.length;
          if (size > 4_000_000) {
            await reader.cancel();
            throw new Error("GitHub response exceeds budget");
          }
          chunks.push(next.value);
        }
      } finally {
        reader.releaseLock();
      }
    const body = Buffer.concat(chunks).toString("utf8");
    return { response, body: JSON.parse(body) as unknown };
  };
  const conversation = async (url: URL, signal?: AbortSignal) => {
    const original = Subject.parse((await request(url, signal)).body);
    const pull = /\/pulls\/\d+$/.test(url.pathname),
      issue = /\/issues\/\d+$/.test(url.pathname);
    const comments: z.infer<typeof ConversationEntry>[] = [],
      reviews: z.infer<typeof ConversationEntry>[] = [],
      inlineReviews: z.infer<typeof ConversationEntry>[] = [];
    const lists: { path: string; entries: z.infer<typeof ConversationEntry>[] }[] = [];
    if (pull)
      lists.push(
        { path: url.pathname.replace("/pulls/", "/issues/") + "/comments", entries: comments },
        { path: url.pathname + "/reviews", entries: reviews },
        { path: url.pathname + "/comments", entries: inlineReviews },
      );
    else if (issue) lists.push({ path: url.pathname + "/comments", entries: comments });
    for (const list of lists) {
      let next: URL | null = new URL(list.path, base);
      next.searchParams.set("per_page", "100");
      const seen = new Set<string>();
      for (let page = 0; next; page++) {
        if (page >= 10 || seen.has(next.href))
          throw new Error("GitHub conversation pagination exceeds budget");
        seen.add(next.href);
        const result = await request(next, signal);
        list.entries.push(...z.array(ConversationEntry).max(100).parse(result.body));
        const link = (result.response.headers.get("link") ?? "")
          .split(",")
          .find((part) => /rel="next"/.test(part));
        const target = link?.match(/<([^>]+)>/)?.[1];
        next = target ? new URL(target, base) : null;
        if (next && next.pathname !== list.path)
          throw new Error("GitHub pagination escaped conversation path");
      }
    }
    return { original, comments, reviews, inlineReviews };
  };
  return {
    id: options.id,
    kind: "github",
    account: options.account,
    capabilities: ["read", "threads", "search", "settle"],
    async threads(args, signal) {
      const input = z.object({ url: z.url() }).parse(args);
      return JSON.parse(JSON.stringify(await conversation(new URL(input.url), signal)));
    },
    async search(args, signal) {
      const input = z
        .object({
          query: z.string().min(1).max(1000),
          page: z.number().int().min(1).max(100).default(1),
        })
        .parse(args);
      const url = new URL(base.href.replace(/\/$/, "") + "/search/issues");
      url.searchParams.set("q", input.query);
      url.searchParams.set("page", String(input.page));
      url.searchParams.set("per_page", "100");
      return z.json().parse((await request(url, signal)).body);
    },
    async settle(args, signal) {
      const input = z.object({ threads: z.array(z.string().regex(/^\d+$/)).max(50) }).parse(args);
      const results: Record<string, string> = {};
      for (const id of input.threads) {
        const notification = Notification.parse(
          (
            await request(
              new URL(base.href.replace(/\/$/, "") + "/notifications/threads/" + id),
              signal,
            )
          ).body,
        );
        const subject = notification.subject.url
          ? Subject.parse((await request(new URL(notification.subject.url), signal)).body)
          : {};
        const { settlement } = githubDisposition(notification, subject, options.account);
        if (settlement) results[id] = settlement;
      }
      return results;
    },
    async readPage({ cursor, limit, signal }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 200)
        throw new Error("Invalid GitHub page budget");
      const state = cursor
        ? Cursor.parse(JSON.parse(cursor))
        : { since: null, page: 1, high: null };
      const url = new URL(`${base.href.replace(/\/$/, "")}/notifications`);
      url.searchParams.set("all", "true");
      url.searchParams.set("per_page", String(Math.min(limit, 100)));
      url.searchParams.set("page", String(state.page));
      // One-second overlap protects equal-timestamp updates; immutable source versions deduplicate it.
      if (state.since)
        url.searchParams.set("since", new Date(Date.parse(state.since) - 1000).toISOString());
      const result = await request(url, signal),
        notifications = z.array(Notification).max(Math.min(limit, 100)).parse(result.body);
      const events = [];
      for (const notification of notifications) {
        const detail = notification.subject.url
          ? await conversation(new URL(notification.subject.url), signal)
          : { original: {}, comments: [], reviews: [], inlineReviews: [] };
        const subject = Subject.parse(detail.original);
        const disposition = githubDisposition(notification, subject, options.account, [
          ...detail.comments,
          ...detail.reviews,
          ...detail.inlineReviews,
        ]);
        const raw = JSON.parse(
          JSON.stringify({
            notification,
            ...detail,
            ...disposition,
          }),
        );
        events.push({
          source: { kind: "github", account: options.account, item: notification.id },
          version: `${notification.updated_at}:${createHash("sha256").update(JSON.stringify(raw)).digest("hex")}`,
          changedAt: Date.parse(notification.updated_at),
          sourceUrl: subject.html_url ?? `https://github.com/${notification.repository.full_name}`,
          body: [
            notification.subject.title,
            subject.body ?? "",
            ...[...detail.comments, ...detail.reviews, ...detail.inlineReviews].map((entry) =>
              [entry.user?.login, entry.state, entry.body].filter(Boolean).join(": "),
            ),
          ].join("\n"),
          raw,
          sourceTriage: connectorSourceTriage({
            tier: disposition.triage.tier,
            reason: disposition.triage.reason,
          }),
          ...(disposition.settlement
            ? { settlement: connectorSettlement(disposition.settlement) }
            : {}),
          attachments: [],
        });
      }
      const high = notifications.reduce<string | null>(
        (latest, item) => (!latest || item.updated_at > latest ? item.updated_at : latest),
        state.high ?? state.since,
      );
      const hasMore = /rel="next"/.test(result.response.headers.get("link") ?? "");
      return {
        events,
        hasMore,
        cursor: JSON.stringify(
          hasMore ? { ...state, high, page: state.page + 1 } : { since: high, high: null, page: 1 },
        ),
      };
    },
  };
}
