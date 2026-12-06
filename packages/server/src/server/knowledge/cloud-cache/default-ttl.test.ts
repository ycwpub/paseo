import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { CloudDocumentCacheService } from "./service.js";

test("the default TTL survives reopening and revalidates at exactly 24 hours", async () => {
  const paseoHome = await mkdtemp(path.join(tmpdir(), "paseo-default-cloud-ttl-"));
  // Deterministic policy coverage, not evidence of 24 hours of real elapsed time.
  const startedAt = Date.parse("2026-12-06T00:00:00.000Z");
  let nowMs = startedAt;
  const inputs: unknown[] = [];
  const reader = {
    async fetch(input: unknown) {
      inputs.push(input);
      return {
        content: "# document",
        etag: '"v1"',
        lastModified: null,
        notModified: inputs.length > 1,
      };
    },
  };
  const open = () =>
    new CloudDocumentCacheService({
      paseoHome,
      logger: createTestLogger(),
      reader,
      now: () => new Date(nowMs),
    });
  const target = { scope: "global" as const, source: "https://example.com/document" };
  try {
    const initial = await open().resolve(target);
    nowMs = startedAt + 24 * 60 * 60 * 1000 - 1;
    const fresh = await open().resolve(target);
    expect(fresh.checkedAt).toBe(initial.checkedAt);
    expect(inputs).toHaveLength(1);

    nowMs += 1;
    const revalidated = await open().resolve(target);
    expect(inputs).toHaveLength(2);
    expect(inputs[1]).toMatchObject({ source: target.source, etag: '"v1"' });
    expect(revalidated).toMatchObject({
      cached: true,
      stale: false,
      cachedAt: initial.cachedAt,
      checkedAt: new Date(nowMs).toISOString(),
      content: initial.content,
    });
  } finally {
    await rm(paseoHome, { recursive: true, force: true });
  }
});
