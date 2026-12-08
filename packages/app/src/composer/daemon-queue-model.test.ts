import { describe, expect, it } from "vitest";
import type { QueuedInputProjection } from "@getpaseo/protocol/queued-input-messages";
import {
  classifyQueuedInputError,
  classifyQueuedInputStatus,
  isStaleRevisionError,
  promptToText,
  sortQueuedInputs,
} from "@/composer/daemon-queue-model";

function record(
  inputId: string,
  status: QueuedInputProjection["status"],
  prompt: string | unknown[] = inputId,
): QueuedInputProjection {
  return {
    inputId,
    agentId: "agent",
    revision: 1,
    status,
    prompt,
    resources: { selectedMcpServerIds: [], selectedSkillIds: [] },
  };
}

describe("daemon queue status classification", () => {
  it("classifies queued as mutable, delivering/unknown as uncertain, the rest as terminal", () => {
    expect(classifyQueuedInputStatus("queued")).toBe("mutable");
    expect(classifyQueuedInputStatus("delivering")).toBe("uncertain");
    expect(classifyQueuedInputStatus("unknown")).toBe("uncertain");
    expect(classifyQueuedInputStatus("delivered")).toBe("terminal");
    expect(classifyQueuedInputStatus("deleted")).toBe("terminal");
    expect(classifyQueuedInputStatus("expired")).toBe("terminal");
  });

  it("sorts mutable first, then uncertain, then terminal, preserving store order within a group", () => {
    const records = [
      record("terminal-1", "delivered"),
      record("queued-2", "queued"),
      record("unknown-1", "unknown"),
      record("queued-1", "queued"),
      record("expired-1", "expired"),
      record("delivering-1", "delivering"),
    ];
    expect(sortQueuedInputs(records).map((r) => r.inputId)).toEqual([
      "queued-2",
      "queued-1",
      "unknown-1",
      "delivering-1",
      "terminal-1",
      "expired-1",
    ]);
  });

  it("does not mutate the input list", () => {
    const records = [record("queued-1", "queued"), record("delivered-1", "delivered")];
    const snapshot = [...records];
    sortQueuedInputs(records);
    expect(records).toEqual(snapshot);
  });
});

describe("prompt normalization", () => {
  it("returns a string prompt unchanged", () => {
    expect(promptToText("hello world")).toBe("hello world");
  });

  it("extracts text from string content blocks", () => {
    expect(promptToText(["one", "two"])).toBe("one\ntwo");
  });

  it("extracts text/content fields from object content blocks and skips empty parts", () => {
    expect(
      promptToText([
        { text: "first" },
        { content: "second" },
        { image: "data:image/png" },
        "third",
      ]),
    ).toBe("first\nsecond\nthird");
  });

  it("returns an empty string when no textual part is present", () => {
    expect(promptToText([{ image: "data:image/png" }])).toBe("");
  });
});

describe("error classification", () => {
  it("classifies stale revision and conflict from the store error messages", () => {
    expect(classifyQueuedInputError(new Error("revision"))).toBe("stale-revision");
    expect(classifyQueuedInputError(new Error("conflict"))).toBe("conflict");
    expect(isStaleRevisionError(new Error("revision"))).toBe(true);
    expect(isStaleRevisionError(new Error("conflict"))).toBe(true);
  });

  it("classifies capability errors as unavailable and everything else as other", () => {
    expect(classifyQueuedInputError(new Error("Daemon does not support daemonQueuedInput"))).toBe(
      "unavailable",
    );
    expect(classifyQueuedInputError(new Error("network failure"))).toBe("other");
    expect(classifyQueuedInputError("offline")).toBe("other");
    expect(isStaleRevisionError(new Error("network failure"))).toBe(false);
  });
});
