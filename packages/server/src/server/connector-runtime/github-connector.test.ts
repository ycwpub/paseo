import { createServer } from "node:http";
import { expect, test } from "vitest";
import { createGitHubConnector } from "./github-connector.js";
import { githubDisposition } from "./github-connector.js";

test("reason triage follows Persona's human/bot, team mention and authored review distinctions", () => {
  const notification = {
    id: "1",
    updated_at: "2026-12-12T00:00:00Z",
    reason: "mention",
    unread: true,
    subject: { title: "Issue", type: "Issue", url: "https://api.github.com/repos/a/b/issues/1" },
    repository: { full_name: "a/b" },
  };
  expect(
    githubDisposition(notification, { user: { login: "bot[bot]", type: "Bot" } }, "me").triage.tier,
  ).toBe("fyi");
  expect(githubDisposition({ ...notification, reason: "team_mention" }, {}, "me").triage.tier).toBe(
    "fyi",
  );
  expect(
    githubDisposition({ ...notification, reason: "author" }, {}, "me", [
      { id: 1, state: "CHANGES_REQUESTED", user: { login: "human" } },
    ]).triage.tier,
  ).toBe("needs_you");
  expect(
    githubDisposition({ ...notification, reason: "author" }, {}, "me", [
      { id: 1, state: "APPROVED", user: { login: "human" } },
    ]).triage.tier,
  ).toBe("fyi");
  expect(githubDisposition({ ...notification, reason: "author" }, {}, "me").triage.tier).toBe(
    "model",
  );
  expect(githubDisposition({ ...notification, reason: "subscribed" }, {}, "me").triage.tier).toBe(
    "noise",
  );
});

test("GitHub reads every comment/review page, triages reasons, and returns explicit settlement", async () => {
  let state = "open",
    merged = false,
    unread = true,
    reviewers = ["me"],
    fail = false;
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(req.url!);
    res.setHeader("content-type", "application/json");
    const url = new URL(req.url!, baseUrl);
    if (fail && url.pathname.endsWith("/reviews")) {
      res.statusCode = 429;
      res.setHeader("retry-after", "8");
      return res.end("{}");
    }
    if (url.pathname === "/notifications")
      return res.end(
        JSON.stringify([
          {
            id: "n",
            unread,
            updated_at: "2026-12-12T00:00:00Z",
            reason: "review_requested",
            subject: { title: "PR", type: "PullRequest", url: baseUrl + "/repos/a/b/pulls/7" },
            repository: { full_name: "a/b" },
          },
        ]),
      );
    if (url.pathname === "/repos/a/b/pulls/7")
      return res.end(
        JSON.stringify({
          body: "PR body",
          state,
          merged,
          requested_reviewers: reviewers.map((login) => ({ login })),
          requested_teams: [],
          html_url: "https://github.com/a/b/pull/7",
        }),
      );
    const page = url.searchParams.get("page") ?? "1";
    if (page === "1") res.setHeader("link", "<" + baseUrl + url.pathname + '?page=2>; rel="next"');
    res.end(
      JSON.stringify([
        {
          id: page,
          body: url.pathname + " body " + page,
          state: "COMMENTED",
          user: { login: "other" },
        },
      ]),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const source = createGitHubConnector({ id: "gh", account: "me", token: "test", baseUrl });
  const read = () => source.readPage({ cursor: null, limit: 1 });
  try {
    const first = await read();
    expect(first.events[0]?.body).toContain("/reviews body 2");
    expect(first.events[0]?.body).toContain("/pulls/7/comments body 2");
    expect(first.events[0]?.body).toContain("/issues/7/comments body 2");
    expect(first.events[0]?.raw).toMatchObject({
      triage: { tier: "needs_you", reason: "review_requested" },
      settlement: null,
    });
    unread = false;
    expect((await read()).events[0]?.raw).toMatchObject({ settlement: "read" });
    unread = true;
    merged = true;
    expect((await read()).events[0]?.raw).toMatchObject({ settlement: "merged" });
    merged = false;
    state = "closed";
    expect((await read()).events[0]?.raw).toMatchObject({ settlement: "closed" });
    state = "open";
    reviewers = [];
    expect((await read()).events[0]?.raw).toMatchObject({ settlement: "request_withdrawn" });
    fail = true;
    await expect(read()).rejects.toThrow(/429.*8/);
    expect(paths.some((p) => p.includes("page=2"))).toBe(true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
