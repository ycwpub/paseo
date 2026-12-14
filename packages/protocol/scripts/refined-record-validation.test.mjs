import assert from "node:assert/strict";
import { test } from "node:test";
import { refineRecords } from "./refined-record-validation.mjs";

test("delegates refined records and leaves ordinary record extraction unchanged", () => {
  const calls = [];
  const registry = {
    record: (def, ctx) => {
      calls.push([def, ctx]);
      return "record";
    },
  };
  const context = {
    fallback: (kind) => {
      assert.equal(kind, "refine");
      return "zod";
    },
  };
  refineRecords(registry);
  assert.equal(registry.record({ checks: [{}] }, context), "zod");
  assert.deepEqual(calls, []);
  const ordinary = { checks: [] };
  assert.equal(registry.record(ordinary, context), "record");
  assert.deepEqual(calls, [[ordinary, context]]);
});
