import { readFileSync } from "node:fs";
import protobuf from "protobufjs";
import { expect, it } from "vitest";
import { decodeMessage } from "./proto.js";
import { LarkCardBackfill } from "./card-backfill.js";

const root = protobuf.parse(
  readFileSync(new URL("./lark.proto", import.meta.url), "utf8") +
    `
message cardFixture {
 message CardContent { string cardId=25; }
 message Request { repeated Biz bizId=2; int32 bizType=3; message Biz { string bizId=1; string hostCardId=3; } }
 message Response { map<string,Result> bizResults=2; }
 message Result { int32 errCode=1; Card card=3; }
 message Card { Content content=3; message Content { string card=1; } }
}`,
).root;
const encode = (name: string, value: Record<string, unknown>) => {
  const type = root.lookupType(`lark.cardFixture.${name}`);
  return Buffer.from(type.encode(type.fromObject(value)).finish());
};
it("loads native schema 2 card body, excludes summary/header/actions and preserves retry on failure", async () => {
  const message = decodeMessage(
    { id: "reply", type: 14, content: encode("CardContent", { cardId: "card" }) },
    false,
  );
  let failed = false;
  const backfill = new LarkCardBackfill(
    async (command, payload) => {
      expect(command).toBe(1109003);
      const type = root.lookupType("lark.cardFixture.Request");
      expect(type.toObject(type.decode(payload))).toMatchObject({
        bizType: 1,
        bizId: [{ bizId: "reply", hostCardId: "card" }],
      });
      return encode("Response", {
        bizResults: {
          reply: failed
            ? { errCode: 403 }
            : {
                card: {
                  content: {
                    card: JSON.stringify({
                      body: {
                        elements: [
                          {
                            tag: "markdown",
                            content: "Upgrade to the latest app version to view the content",
                          },
                        ],
                      },
                      config: { summary: { content: "/ai false summary" } },
                      header: { title: { content: "/ai false title" } },
                      newBody: {
                        tag: "body",
                        property: {
                          elements: [
                            {
                              tag: "markdown",
                              property: {
                                elements: [{ tag: "plain_text", property: { content: "/ai 1+1" } }],
                                value: { content: "/ai false action" },
                              },
                            },
                          ],
                        },
                      },
                    }),
                  },
                },
              },
        },
      });
    },
    () => {
      throw Object.assign(Error("retry"), { code: "LARK_BACKFILL_GAP" });
    },
  );
  await backfill.enrich([message]);
  expect(message.content).toBe("/ai 1+1");
  const decodedContent = JSON.parse(String(message.raw.content));
  expect(decodedContent.text).toBe("/ai 1+1");
  expect(decodedContent.newBody.property.elements[0].property.value).toEqual({
    content: "/ai false action",
  });
  expect(decodedContent.header.title.content).toBe("/ai false title");
  failed = true;
  await expect(backfill.enrich([message])).rejects.toMatchObject({ code: "LARK_BACKFILL_GAP" });
});

it.each(["streamingMode", "streaming_mode"])(
  "preserves %s until the card is finalized",
  async (key) => {
    const message = decodeMessage(
      { id: "reply", type: 14, content: encode("CardContent", { cardId: "card" }) },
      false,
    );
    let streaming = true;
    const backfill = new LarkCardBackfill(
      async () =>
        encode("Response", {
          bizResults: {
            reply: {
              card: {
                content: {
                  card: JSON.stringify({
                    config: { [key]: streaming },
                    newBody: {
                      property: {
                        elements: [
                          {
                            tag: "markdown",
                            property: { content: streaming ? "..." : "final answer" },
                          },
                        ],
                      },
                    },
                  }),
                },
              },
            },
          },
        }),
      () => {
        throw Error("gap");
      },
    );
    await backfill.enrich([message]);
    expect(message.raw.cardStreaming).toBe(true);
    streaming = false;
    await backfill.enrich([message]);
    expect(message.content).toBe("final answer");
    expect(message.raw.cardStreaming).toBe(false);
  },
);
