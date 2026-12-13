import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import pino from "pino";
import { afterEach, beforeEach, expect, test } from "vitest";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { createReviewHandler } from "./portal.js";
import { personalExperienceSchema } from "./schema.js";
import { PersonalExperienceService } from "./service.js";

let directory: string;
let database: DaemonDatabase;
let service: PersonalExperienceService;
let dom: JSDOM | undefined;
let now: number;
const owner = { ownerId: "owner", scopes: ["experience:write", "experience:review"] };
const origin = "https://review.example";
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "paseo-portal-dom-"));
  now = Date.now();
  database = openDaemonDatabase({
    path: join(directory, "review.sqlite"),
    modules: [personalExperienceSchema],
    logger: pino({ level: "silent" }),
  });
  service = new PersonalExperienceService(database, { mode: "live", now: () => now });
});
afterEach(() => {
  dom?.window.close();
  dom = undefined;
  database.close();
  rmSync(directory, { force: true, recursive: true });
});

async function mount(permission: "read" | "comment" = "comment") {
  const card = service.createCard(owner, {
    conversationId: "private",
    title: '<img src=x onerror="alert(1)">',
    kind: "html",
    values: {},
    html: '<h2 onclick="alert(1)">Safe heading</h2><script>alert(1)</script><img src="https://evil.example/track"><form action="https://evil.example"><input></form><a href="javascript:alert(1)">bad link</a>',
  });
  const review = await service.createReview(owner, {
    title: "<script>bad title</script>",
    cardIds: [card.id],
    expiresAt: now + 120000,
  });
  const invite = await service.createInvite(owner, {
    reviewId: review.id,
    label: "<b>Reviewer</b>",
    permission,
    password: "separate-secret",
    expiresAt: now + 90000,
  });
  const handler = createReviewHandler(service, { origin });
  const shell = await handler(new Request(origin + "/persona-review"));
  const requests: { path: string; body?: string }[] = [];
  let loseCommentResponse = false;
  let loseRefresh = false;
  dom = new JSDOM(await shell!.text(), {
    url: origin + "/persona-review#token=" + invite.token,
    runScripts: "dangerously",
    beforeParse(window) {
      Object.defineProperty(window.crypto, "randomUUID", { value: randomUUID });
      window.fetch = async (url, options) => {
        const path = String(url);
        requests.push({ path, body: options?.body as string | undefined });
        if (path.endsWith("/snapshot") && loseRefresh) {
          loseRefresh = false;
          throw Error("Refresh connection lost");
        }
        const request = new Request(new URL(path, origin), {
          ...options,
          headers: { ...options?.headers, ...(options?.method === "POST" ? { origin } : {}) },
        });
        const response = await handler(request);
        if (!response) throw Error("Unexpected unscoped request");
        if (path.endsWith("/comment") && loseCommentResponse) {
          loseCommentResponse = false;
          throw Error("Comment response lost");
        }
        return response;
      };
    },
  });
  const document = dom.window.document;
  const unlock = (password: string) => {
    (document.querySelector("#password") as HTMLInputElement).value = password;
    document
      .querySelector("#unlock")!
      .dispatchEvent(new dom!.window.Event("submit", { cancelable: true }));
  };
  const click = (label: string) => {
    const button = [...document.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === label,
    );
    expect(button, label).toBeDefined();
    button!.click();
  };
  return {
    document,
    invite,
    review,
    requests,
    unlock,
    click,
    loseComment: () => {
      loseCommentResponse = true;
    },
    loseNextRefresh: () => {
      loseRefresh = true;
    },
  };
}

test("portal removes fragment credentials, unlocks with a password, and escapes all snapshot content", async () => {
  const page = await mount();
  expect(dom!.window.location.hash).toBe("");
  expect((page.document.querySelector("#token") as HTMLInputElement).value).toBe(page.invite.token);
  page.unlock("wrong");
  await expect.poll(() => page.document.querySelector("#error")!.textContent).toBe("UNAUTHORIZED");
  page.unlock("separate-secret");
  await expect
    .poll(() => page.document.querySelector("#unlock")!.hasAttribute("hidden"))
    .toBe(true);
  expect((page.document.querySelector("#token") as HTMLInputElement).value).toBe("");
  expect((page.document.querySelector("#password") as HTMLInputElement).value).toBe("");
  const root = page.document.querySelector("#review")!;
  expect(root.querySelector("h2")!.textContent).toBe(page.review.title);
  expect(root.querySelector("h3")!.textContent).toBe(page.review.sections[0].title);
  expect(root.querySelectorAll("script,img,form")).toHaveLength(0);
  const frame = root.querySelector("iframe")!;
  expect(frame.getAttribute("sandbox")).toBe("");
  expect(frame.srcdoc).toContain("Safe heading");
  expect(frame.srcdoc).not.toMatch(/onclick|<script|<img|<form|javascript:|evil\.example/);
  expect(page.requests.every((request) => request.path.startsWith("/persona-review/"))).toBe(true);
});

test("lost comment acknowledgement retries the identical request, statuses refresh, and revocation fails closed", async () => {
  const page = await mount();
  page.unlock("separate-secret");
  await expect.poll(() => page.document.querySelector("textarea")).not.toBeNull();
  (page.document.querySelector("textarea") as HTMLTextAreaElement).value =
    "<img src=x> Please revise";
  page.loseComment();
  page.click("Add comment");
  await expect
    .poll(() => page.document.querySelector("#error")!.textContent)
    .toMatch(/response lost/);
  page.click("Add comment");
  await expect
    .poll(() => page.document.querySelector("#review")!.textContent)
    .toContain("Status: open");
  const comments = page.requests.filter((request) => request.path.endsWith("/comment"));
  expect(comments).toHaveLength(2);
  expect(comments[1].body).toBe(comments[0].body);
  const saved = service.getReview(owner, page.review.id).comments;
  expect(saved).toHaveLength(1);
  expect(page.document.querySelector("#review img")).toBeNull();
  service.resolveComment(owner, {
    reviewId: page.review.id,
    commentId: saved[0].id,
    expectedRevision: 1,
    status: "in_progress",
  });
  page.click("Refresh review");
  await expect
    .poll(() => page.document.querySelector("#review")!.textContent)
    .toContain("Status: in_progress");
  service.revokeInvite(owner, { reviewId: page.review.id, inviteId: page.invite.id });
  page.click("Refresh review");
  await expect.poll(() => page.document.querySelector("#error")!.textContent).toBe("REVOKED");
  expect(page.document.querySelector("#review")!.childNodes).toHaveLength(0);
});

test("a successful comment followed by a lost refresh does not create a second comment on retry", async () => {
  const page = await mount();
  page.unlock("separate-secret");
  await expect.poll(() => page.document.querySelector("textarea")).not.toBeNull();
  (page.document.querySelector("textarea") as HTMLTextAreaElement).value = "Please revise";
  page.loseNextRefresh();
  page.click("Add comment");
  await expect
    .poll(() => page.document.querySelector("#error")!.textContent)
    .toMatch(/Refresh connection lost/);
  page.click("Add comment");
  await expect
    .poll(() => page.document.querySelector("#review")!.textContent)
    .toContain("Status: open");
  expect(service.getReview(owner, page.review.id).comments).toHaveLength(1);
});

test("read-only invite exposes no comment UI and expiry blocks refresh", async () => {
  const page = await mount("read");
  page.unlock("separate-secret");
  await expect
    .poll(() => page.document.querySelector("#unlock")!.hasAttribute("hidden"))
    .toBe(true);
  expect(page.document.querySelector("textarea")).toBeNull();
  now += 90000;
  page.click("Refresh review");
  await expect.poll(() => page.document.querySelector("#error")!.textContent).toBe("EXPIRED");
});

test("reviewer portal renders quote selection, reply threads and owner handling history", async () => {
  const card = service.createCard(owner, {
    conversationId: "private",
    title: "Decision",
    kind: "form",
    fields: [{ id: "answer", label: "Answer", kind: "text", required: true }],
    values: { answer: "first draft" },
  });
  const review = await service.createReview(owner, {
    title: "Review",
    cardIds: [card.id],
    expiresAt: now + 120000,
  });
  const invite = await service.createInvite(owner, {
    reviewId: review.id,
    label: "Reviewer",
    permission: "comment",
    password: "separate-secret",
    expiresAt: now + 90000,
  });
  const sectionId = review.sections[0].id;
  const session = await service.unlockInvite({ token: invite.token, password: "separate-secret" });
  const parent = service.comment(session.token, {
    sectionId,
    clientSubmitId: "c1",
    body: "Please revise",
  });
  service.ownerComment(owner, {
    reviewId: review.id,
    sectionId,
    clientSubmitId: "c2",
    body: "Revised the draft",
    parentId: parent.id,
    visibility: "public",
  });
  service.resolveComment(owner, {
    reviewId: review.id,
    commentId: parent.id,
    expectedRevision: 1,
    status: "resolved",
    resolutionNote: "fixed in v2",
  });
  const handler = createReviewHandler(service, { origin });
  const shell = await handler(new Request(origin + "/persona-review"));
  dom = new JSDOM(await shell!.text(), {
    url: origin + "/persona-review#token=" + invite.token,
    runScripts: "dangerously",
    beforeParse(window) {
      Object.defineProperty(window.crypto, "randomUUID", { value: randomUUID });
      window.fetch = async (url, options) => {
        const request = new Request(new URL(String(url), origin), {
          ...options,
          headers: { ...options?.headers, ...(options?.method === "POST" ? { origin } : {}) },
        });
        const response = await handler(request);
        if (!response) throw Error("Unexpected unscoped request");
        return response;
      };
    },
  });
  const document = dom.window.document;
  (document.querySelector("#password") as HTMLInputElement).value = "separate-secret";
  document
    .querySelector("#unlock")!
    .dispatchEvent(new dom!.window.Event("submit", { cancelable: true }));
  await expect.poll(() => document.querySelector("#unlock")!.hasAttribute("hidden")).toBe(true);
  const text = document.querySelector("#review")!.textContent!;
  expect(text).toContain("Please revise");
  expect(text).toContain("Revised the draft");
  expect(text).toContain("Status: resolved");
  expect(text).toContain("Resolution: fixed in v2");
  expect(document.querySelector(".selectable")).toBeTruthy();
  expect(
    [...document.querySelectorAll("button")].some(
      (button) => button.textContent === "Quote selection",
    ),
  ).toBe(true);
  expect(
    [...document.querySelectorAll("button")].some((button) => button.textContent === "Reply"),
  ).toBe(true);
});

test("definitively invalid comment can be corrected, and manual refresh clears acknowledged retries", async () => {
  const page = await mount();
  page.unlock("separate-secret");
  await expect.poll(() => page.document.querySelector("textarea")).not.toBeNull();
  page.click("Add comment");
  await expect
    .poll(() => page.document.querySelector("#error")!.textContent)
    .toMatch(/correct the comment/);
  expect((page.document.querySelector("textarea") as HTMLTextAreaElement).disabled).toBe(false);
  (page.document.querySelector("textarea") as HTMLTextAreaElement).value = "First comment";
  page.loseNextRefresh();
  page.click("Add comment");
  await expect
    .poll(() => page.document.querySelector("#error")!.textContent)
    .toMatch(/Refresh connection lost/);
  page.click("Refresh review");
  await expect
    .poll(() => page.document.querySelector("#review")!.textContent)
    .toContain("First comment");
  (page.document.querySelector("textarea") as HTMLTextAreaElement).value = "Second comment";
  page.click("Add comment");
  await expect
    .poll(() => page.document.querySelector("#review")!.textContent)
    .toContain("Second comment");
  expect(service.getReview(owner, page.review.id).comments).toHaveLength(2);
});
