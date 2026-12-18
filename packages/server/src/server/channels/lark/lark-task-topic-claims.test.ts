import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { LarkTaskTopicClaims, type LarkTopicOwner } from "./lark-task-topic-claims.js";

it("restores legacy review occupancy before the first new claim without an existing claim file", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "workbench-claims-upgrade-"));
  try {
    const old: LarkTopicOwner = {
      kind: "substitute",
      taskId: "old-review",
      accountId: "a",
      chatId: "c",
      rootId: "root",
      messageId: "old",
    };
    const claims = new LarkTaskTopicClaims(
      ...([home, () => [old]] as unknown as ConstructorParameters<typeof LarkTaskTopicClaims>),
    );
    const result = await claims.claim(
      { ...old, kind: "group", taskId: "new", messageId: "new" },
      () => true,
    );
    expect(result).toMatchObject({ allowed: false, winner: { taskId: "old-review" } });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it("fails closed on ambiguous legacy occupants instead of choosing a winner by store order", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "workbench-claims-conflict-"));
  try {
    const one: LarkTopicOwner = {
      kind: "substitute",
      taskId: "review",
      accountId: "a",
      chatId: "c",
      rootId: "root",
      messageId: "one",
    };
    const two: LarkTopicOwner = { ...one, kind: "group", taskId: "unknown", messageId: "two" };
    const claims = new LarkTaskTopicClaims(
      ...([home, () => [one, two]] as unknown as ConstructorParameters<typeof LarkTaskTopicClaims>),
    );
    expect(await claims.claim(one, () => true)).toMatchObject({
      allowed: false,
      conflict: [one, two],
    });
    expect(await claims.claim(two, () => true)).toMatchObject({
      allowed: false,
      conflict: [one, two],
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it("never overwrites an unreadable winner snapshot after a failed claim", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "workbench-claims-"));
  try {
    const claims = new LarkTaskTopicClaims(home);
    const owner: LarkTopicOwner = {
      kind: "substitute",
      taskId: "task",
      accountId: "account",
      chatId: "chat",
      rootId: "root",
      messageId: "message",
    };
    await claims.claim(owner, () => true);
    await writeFile(claims.filePath, "invalid snapshot");
    const recovered = new LarkTaskTopicClaims(home);
    await expect(recovered.claim(owner, () => true)).rejects.toThrow();
    await expect(recovered.claim({ ...owner, taskId: "other" }, () => true)).rejects.toThrow();
    expect(await readFile(claims.filePath, "utf8")).toBe("invalid snapshot");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it("keeps ambiguous legacy failures blocked until explicit resolution", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "workbench-claims-failed-"));
  try {
    const one: LarkTopicOwner = {
      kind: "substitute",
      taskId: "one",
      accountId: "a",
      chatId: "c",
      rootId: "r",
      messageId: "m",
    };
    const two = { ...one, taskId: "two", messageId: "m2" };
    const claims = new LarkTaskTopicClaims(home, () => [one, two]);
    const claim = claims.claim.bind(claims) as (
      owner: LarkTopicOwner,
      active: () => boolean,
      unresolved: () => boolean,
    ) => ReturnType<typeof claims.claim>;
    expect(
      await claim(
        one,
        () => false,
        () => true,
      ),
    ).toMatchObject({ allowed: false, conflict: [one, two] });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it("never rewrites an existing message winner when a later active topic blocks its redelivery", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "workbench-claims-winner-"));
  try {
    const claims = new LarkTaskTopicClaims(home);
    const one: LarkTopicOwner = {
      kind: "substitute",
      taskId: "one",
      accountId: "a",
      chatId: "c",
      rootId: "r",
      messageId: "m",
    };
    const two = { ...one, taskId: "two", messageId: "m2" };
    await claims.claim(one, () => false);
    await claims.claim(two, () => false);
    expect(await claims.claim(one, () => true)).toMatchObject({ allowed: false, winner: two });
    expect(await claims.claim({ ...one, taskId: "third" }, () => false)).toMatchObject({
      allowed: false,
      winner: one,
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it("rejects ambiguous interrupted message ownership but releases the topic for new messages", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "workbench-claims-history-conflict-"));
  try {
    const one: LarkTopicOwner = {
      kind: "substitute",
      taskId: "one",
      accountId: "a",
      chatId: "c",
      rootId: "r",
      messageId: "m",
    };
    const two = { ...one, taskId: "two" };
    const claims = new LarkTaskTopicClaims(
      home,
      () => [],
      () => [one, two],
    );
    expect(await claims.claim(one, () => false)).toMatchObject({
      allowed: false,
      conflict: [one, two],
    });
    expect(
      await claims.claim({ ...one, taskId: "new", messageId: "new" }, () => false),
    ).toMatchObject({ allowed: true });
    const reopened = new LarkTaskTopicClaims(home);
    expect(await reopened.claim(two, () => false)).toMatchObject({
      allowed: false,
      conflict: [one, two],
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it("topicOwner returns the unique bound owner and null for unknown topics", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "workbench-claims-lookup-"));
  try {
    const claims = new LarkTaskTopicClaims(home);
    const owner: LarkTopicOwner = {
      kind: "substitute",
      taskId: "task-1",
      accountId: "account-1",
      chatId: "chat-1",
      rootId: "root-1",
      messageId: "message-1",
    };
    await claims.claim(owner, () => true);
    await claims.initialize();
    expect(claims.topicOwner("account-1", "chat-1", "root-1")).toEqual(owner);
    expect(claims.topicOwner("account-1", "chat-1", "root-2")).toBeNull();
    expect(claims.topicOwner("account-2", "chat-1", "root-1")).toBeNull();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it("topicOwner fails closed when the topic has a conflict record", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "workbench-claims-lookup-conflict-"));
  try {
    const one: LarkTopicOwner = {
      kind: "substitute",
      taskId: "one",
      accountId: "a",
      chatId: "c",
      rootId: "r",
      messageId: "m1",
    };
    const two: LarkTopicOwner = {
      kind: "group",
      taskId: "two",
      accountId: "a",
      chatId: "c",
      rootId: "r",
      messageId: "m2",
    };
    const claims = new LarkTaskTopicClaims(home, () => [one, two]);
    await claims.initialize();
    expect(claims.topicOwner("a", "c", "r")).toBeNull();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
