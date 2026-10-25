import { describe, expect, test } from "vitest";
import {
  decodeHelperInstallFrame,
  encodeHelperInstallFrame,
  HelperInstallOpcode,
} from "./helper-install-frames.js";

const taskId = "a128d136-6bb9-4315-ad92-79ce339bc1b0";

describe("helper authorization binary transport", () => {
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
