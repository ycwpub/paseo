import { readFileSync } from "node:fs";
import protobuf from "protobufjs";
import { describe, expect, it } from "vitest";
import { encodePutMessageRequest } from "./proto.js";

const root = protobuf.parse(readFileSync(new URL("./lark.proto", import.meta.url), "utf8"), {
  keepCase: true,
}).root;
describe("personal send request identity", () => {
  it("preserves the persisted request ID for repeated sends including quote and thread replies", () => {
    const input = {
      chatId: "7711111111111111111",
      text: "回复",
      requestId: "stable-send",
      rootId: "7712222222222222222",
      quote: true,
    };
    const type = root.lookupType("lark.messages.PutMessageRequest");
    const first = type.toObject(type.decode(encodePutMessageRequest(input)), { longs: String });
    const second = type.toObject(type.decode(encodePutMessageRequest(input)), { longs: String });
    expect(first).toMatchObject({ cid: "stable-send", chatId: input.chatId, rootId: input.rootId });
    expect(second.cid).toBe(first.cid);
  });
});
