import { describe, expect, test } from "vitest";
import { HOST_ROUTE_OPCODE } from "../binary-frames/host-route.js";
import { DiffOpcode } from "../binary-frames/diff.js";
import {
  decodeHelperInstallFrame,
  encodeHelperInstallFrame,
  HelperInstallOpcode,
} from "./helper-install-frames.js";

const taskId = "a128d136-6bb9-4315-ad92-79ce339bc1b0";

describe("helper authorization binary transport", () => {
  test("keeps authorization frames separate from host routing, compression and diff frames", () => {
    const reserved = new Set<number>([HOST_ROUTE_OPCODE, 0x31, ...Object.values(DiffOpcode)]);
    for (const opcode of Object.values(HelperInstallOpcode)) {
      expect(reserved.has(opcode)).toBe(false);
    }
  });

  test("roundtrips terminal input with installation identity", () => {
    const frame = encodeHelperInstallFrame({
      opcode: HelperInstallOpcode.Input,
      taskId,
      payload: new TextEncoder().encode("input\n"),
    });
    const decoded = decodeHelperInstallFrame(frame);
    expect(decoded?.taskId).toBe(taskId);
    expect(new TextDecoder().decode(decoded?.payload)).toBe("input\n");
  });

  test("rejects wrong opcodes, invalid task IDs and oversized input", () => {
    expect(decodeHelperInstallFrame(new Uint8Array([0x02, 0]))).toBeNull();
    expect(() =>
      encodeHelperInstallFrame({
        opcode: HelperInstallOpcode.Input,
        taskId: "bad",
        payload: new Uint8Array(),
      }),
    ).toThrow();
    expect(() =>
      encodeHelperInstallFrame({
        opcode: HelperInstallOpcode.Input,
        taskId,
        payload: new Uint8Array(4097),
      }),
    ).toThrow();
  });

  test("does not accept a truncated authorization frame", () => {
    expect(decodeHelperInstallFrame(new Uint8Array([HelperInstallOpcode.Input]))).toBeNull();
  });
});
