import { readFileSync } from "node:fs";
import protobuf from "protobufjs";
import { describe, expect, it } from "vitest";
import {
  decodeCompleteFileUploadRequest,
  decodeCompleteFileUploadResponse,
  decodeCreateFileUploadRequest,
  decodeCreateFileUploadResponse,
  decodeFrame,
  decodeChatsResponse,
  decodeChattersResponse,
  decodeMessageContent,
  decodeMessage,
  decodePersonalMessagePayload,
  preconvertPersonalMessageContent,
  decodePacket,
  decodePushMessages,
  decodePutFileResponse,
  decodePutMessageResponse,
  decodePutTransmitMessageRequest,
  decodePutTransmitMessageResponse,
  decodeUploadFilePartResponse,
  encodeCompleteFileUploadRequest,
  encodeCompleteFileUploadResponse,
  encodeCreateFileUploadRequest,
  encodeCreateFileUploadResponse,
  encodeFrame,
  encodePacket,
  encodePutFileMessageRequest,
  encodePutFileResponse,
  encodePutImageMessageRequest,
  encodePutMessageRequest,
  encodePutTransmitMessageRequest,
  encodePutTransmitMessageResponse,
  encodeUploadFilePartResponse,
} from "./proto.js";

const root = protobuf.parse(readFileSync(new URL("./lark.proto", import.meta.url), "utf8"), {
  keepCase: true,
}).root;

const encode = (name: string, value: Record<string, unknown>): Buffer =>
  Buffer.from(
    root
      .lookupType(`lark.${name}`)
      .encode(root.lookupType(`lark.${name}`).fromObject(value))
      .finish(),
  );

describe("Lark protocol protobuf", () => {
  it("decodes image properties before exposing personal message content", () => {
    // Independent wire fixture from ImageProperty in Lark 147.0.7727.149 pb_server.desc:
    // token (2), originWidth (7), originHeight (8).
    const property = Buffer.from("120a696d675f76335f6b657938800540e003", "hex");
    const bytes = encode("messages.PostContent", {
      richText: {
        elementIds: ["image"],
        elements: { dictionary: { image: { tag: 2, property } } },
      },
    });
    const message = decodeMessage({ type: 2, content: bytes }, false);
    expect(
      JSON.parse(String(message.raw.content)).richText.elements.dictionary.image.property,
    ).toEqual({
      token: "img_v3_key",
      originWidth: 640,
      originHeight: 480,
    });
  });

  it("upgrades nested Base64 in retained JSON without changing text or ordinary strings", () => {
    const body = {
      text: "edited body",
      richText: {
        elements: {
          dictionary: {
            image: { tag: 2, property: { encoding: "base64", data: "EgppbWdfdjNfa2V5OIAFQOAD" } },
            text: { tag: 1, property: { content: "aW1nX3YzX2tleQ==" } },
          },
        },
      },
      extra: [{ encoding: "base64", data: Buffer.from('{"label":"中文😀"}').toString("base64") }],
      id: "aW1nX3YzX2tleQ==",
    };
    const raw = { type: 2, content: JSON.stringify(body) };
    const converted = preconvertPersonalMessageContent(raw, "different text");
    const expected = {
      ...body,
      richText: {
        elements: {
          dictionary: {
            image: {
              tag: 2,
              property: { token: "img_v3_key", originWidth: 640, originHeight: 480 },
            },
            text: body.richText.elements.dictionary.text,
          },
        },
      },
      extra: [{ label: "中文😀" }],
    };
    expect(JSON.parse(String(converted.content))).toEqual(expected);
    expect(JSON.parse(raw.content)).toEqual(body);
    expect(preconvertPersonalMessageContent(converted, "different text")).toBe(converted);
    expect(
      JSON.parse(decodePersonalMessagePayload(2, Buffer.from(raw.content), body.text)),
    ).toEqual(expected);
  });

  it("converts retained content idempotently and preserves an enriched or edited body", () => {
    const raw = { type: 4, content: "CgMxKzE=", cid: "request" };
    const converted = preconvertPersonalMessageContent(raw, "edited body");
    expect(JSON.parse(String(converted.content))).toEqual({ text: "edited body" });
    expect(preconvertPersonalMessageContent(converted, "edited body")).toBe(converted);
    expect(raw.content).toBe("CgMxKzE=");
    expect(preconvertPersonalMessageContent({ type: "text", content: "CgMxKzE=" }, "text")).toEqual(
      { type: "text", content: "CgMxKzE=" },
    );
    expect(
      JSON.parse(
        String(
          preconvertPersonalMessageContent({ type: 4, content: "not base64!" }, "text").content,
        ),
      ),
    ).toEqual({ text: "text", decodeError: "消息解析失败" });
  });

  it("expands unknown properties without losing repeated values, binary bytes or large integers", () => {
    const property = Buffer.from(
      protobuf.Writer.create()
        .uint32(10)
        .string("中文😀")
        .uint32(10)
        .string("second")
        .uint32(16)
        .uint64("9007199254740993")
        .uint32(26)
        .bytes(Buffer.from([255, 0]))
        .uint32(34)
        .bytes(Buffer.from("0a066e6573746564", "hex"))
        .finish(),
    );
    const content = JSON.stringify({
      richText: {
        elements: {
          dictionary: {
            unknown: {
              tag: 99,
              property: { encoding: "base64", data: property.toString("base64") },
            },
          },
        },
      },
    });
    const body = JSON.parse(decodePersonalMessagePayload(2, Buffer.from(content), "body"));
    expect(body.richText.elements.dictionary.unknown.property).toEqual({
      fields: {
        "1": ["中文😀", "second"],
        "2": ["9007199254740993"],
        "3": [[255, 0]],
        "4": [{ fields: { "1": ["nested"] } }],
      },
    });
    expect(body.text).toBe("body");
  });

  it.each(["not Base64!", "/w==", "EgppbWdf"])(
    "isolates a broken property %s from the message body",
    (data) => {
      const content = JSON.stringify({
        text: "keep body",
        richText: {
          elements: {
            dictionary: {
              image: { tag: 2, property: { encoding: "base64", data } },
              text: { tag: 1, property: "CgR0ZXh0" },
            },
          },
        },
      });
      const body = JSON.parse(decodePersonalMessagePayload(2, Buffer.from(content), "keep body"));
      expect(body.text).toBe("keep body");
      expect(body.richText.elements.dictionary.image.property).toEqual({
        decodeError: "属性解析失败",
      });
      expect(body.richText.elements.dictionary.text.property).toEqual({ content: "text" });
    },
  );

  it.each([4, 2, 14])("preconverts type %s content before task processing", (type) => {
    const property = encode("entities.RichTextElement.TextProperty", { content: "1+1 中文😀" });
    const richText = {
      elementIds: ["text"],
      elements: {
        dictionary: {
          text: { tag: 1, property },
        },
      },
    };
    const contentTypes: Record<number, string> = {
      4: "TextContent",
      2: "PostContent",
      14: "CardContent",
    };
    const bytes = encode(`messages.${contentTypes[type]}`, { richText });
    const message = decodeMessage({ id: "message", type, content: bytes }, false);
    const body = JSON.parse(String(message.raw.content));
    expect(message.content).toBe("1+1 中文😀");
    expect(body.text).toBe(message.content);
    expect(body.richText.elements.dictionary.text.property).toEqual({ content: message.content });
    expect(body.richText.elementIds).toEqual(["text"]);
    expect(message.raw.content).not.toBe(bytes.toString("base64"));
  });

  it("decodes system message templates with rendered variables", () => {
    // Independent wire fixture from a personal gateway SYSTEM message:
    // template (1) and variables map (2) replace {from_user}/{to_chatters}.
    const content = Buffer.from(
      "0a567b66726f6d5f757365727d20696e7669746564207b746f5f63686174746572737d20746f207468652067726f75702e204e6577206d656d626572732063616e207669657720616c6c206368617420686973746f72792e12180a0b746f5f63686174746572731209e883a1e5bf97e9879112130a0966726f6d5f757365721206e794b0e5b0a7180722002a280a0b746f5f6368617474657273121910051a133731303430383437353438353639303236353840012a260a0966726f6d5f75736572121910051a1337353836343934353932333631393538333539400130073a240a0966726f6d5f75736572121710051a13373538363439343539323336313935383335393a260a0b746f5f6368617474657273121710051a133731303430383437353438353639303236353842240a0966726f6d5f75736572121710051a133735383634393435393233363139353833353942260a0b746f5f6368617474657273121710051a1337313034303834373534383536393032363538",
      "hex",
    );
    const message = decodeMessage({ id: "message", type: 6, content }, false);
    expect(message.content).toBe(
      "田尧 invited 胡志金 to the group. New members can view all chat history.",
    );
    expect(JSON.parse(String(message.raw.content))).toMatchObject({
      template:
        "{from_user} invited {to_chatters} to the group. New members can view all chat history.",
      variables: { from_user: "田尧", to_chatters: "胡志金" },
      text: message.content,
    });
    expect(decodeMessageContent(6, Buffer.from([255]))).toBe("[系统消息]");
  });

  it("retains image and file keys from pure media message bodies", () => {
    const imageBytes = encode("messages.PutMessageRequest.Content", {
      imageKey: "img_v3_02abc",
      cryptoToken: "img_v3_02abc",
    });
    const image = decodeMessage({ id: "message", type: 5, content: imageBytes }, false);
    expect(JSON.parse(String(image.raw.content))).toMatchObject({
      imageKey: "img_v3_02abc",
      text: "[图片]",
    });

    const fileBytes = encode("messages.PutMessageRequest.Content", {
      fileKey: "file_v3_02xyz",
      fileName: "report.pdf",
      fileSize: "4096",
    });
    const file = decodeMessage({ id: "message", type: 3, content: fileBytes }, false);
    expect(JSON.parse(String(file.raw.content))).toMatchObject({
      fileKey: "file_v3_02xyz",
      fileName: "report.pdf",
      text: "[文件]",
    });
  });

  it("preserves a JSON card's actions while deriving text only from its visible body", () => {
    const card = {
      elements: [
        { tag: "markdown", content: "1+1" },
        { tag: "button", value: { result_id: 123 } },
      ],
      header: { title: { content: "title" } },
    };
    const message = decodeMessage({ type: 14, content: Buffer.from(JSON.stringify(card)) }, false);
    expect(JSON.parse(String(message.raw.content))).toEqual({ ...card, text: "1+1" });
  });

  it("does not leave malformed personal content as an encoded rule input", () => {
    const message = decodeMessage({ type: 14, content: Buffer.from([255]) }, false);
    expect(JSON.parse(String(message.raw.content))).toMatchObject({
      text: "",
      decodeError: "消息解析失败",
    });
  });

  it("retains the authoritative chatter type from field 9 of a gateway response", () => {
    // Independent wire fixture: map entry 123 -> Chatter { id: 123, type: BOT (2) }.
    // Field numbers and enum values verified against Lark's pb_server.desc.
    const payload = Buffer.from("0a0e0a0331323312070a033132334802", "hex");
    expect(decodeChattersResponse(payload)[0]).toMatchObject({ id: "123", type: 2 });
  });

  it("round-trips WS frames and packets", () => {
    const packet = encodePacket({
      payloadType: 1,
      cmd: 4,
      cid: "request-1",
      payload: Buffer.from([1, 2, 3]),
    });
    expect(decodePacket(packet)).toMatchObject({ payloadType: 1, cmd: 4, cid: "request-1" });

    const frame = encodeFrame({ payloadType: 1, cmd: 4, payload: Buffer.from([4, 5]) });
    expect(decodeFrame(frame)).toMatchObject({
      packet: { payloadType: 1, cmd: 4, payload: Buffer.from([4, 5]) },
    });
  });

  it("decodes rich text from a message push", () => {
    const richText = {
      elementIds: ["root"],
      innerText: "你好，世界",
      elements: {
        dictionary: {
          root: {
            tag: 22,
            childIds: ["paragraph"],
          },
          paragraph: {
            tag: 3,
            childIds: ["text-1"],
          },
          "text-1": {
            tag: 1,
            property: encode("entities.RichTextElement.TextProperty", { content: "你好，世界" }),
          },
        },
      },
    };
    const textContent = encode("messages.TextContent", { richText });
    const push = encode("messages.PushMessagesRequest", {
      messages: {
        om_1: {
          id: "om_1",
          type: 4,
          fromId: "100",
          chatId: "oc_1",
          chatType: 1,
          createTime: 1767225600000,
          position: 3,
          content: textContent,
        },
      },
    });
    expect(decodePushMessages(push)).toMatchObject([
      {
        messageId: "om_1",
        fromId: "100",
        chatId: "oc_1",
        chatType: 1,
        content: "你好，世界",
      },
    ]);
    expect(decodeMessageContent(4, textContent)).toBe("你好，世界");
  });

  it.each([
    {
      schema: "2.0",
      header: { title: { tag: "plain_text", content: "回答" } },
      body: { elements: [{ tag: "markdown", content: "/ai 你好" }] },
      config: { summary: { content: "不应作为正文" } },
    },
    { elements: [{ tag: "div", text: { tag: "lark_md", content: "/ai 你好" } }] },
    {
      json_card: JSON.stringify({ body: { elements: [{ tag: "markdown", content: "/ai 你好" }] } }),
    },
    {
      card: { user_dsl: JSON.stringify({ elements: [{ tag: "markdown", content: "/ai 你好" }] }) },
    },
  ])("decodes the visible body of a JSON card without header or metadata", (card) => {
    expect(decodeMessageContent(14, Buffer.from(JSON.stringify(card)))).toBe("/ai 你好");
  });

  it("decodes the personal gateway card richText field in a message push", () => {
    // Observed personal gateway cards carry the rendered RichText in field 2.
    const richText = encode("entities.RichText", {
      elementIds: ["p"],
      elements: {
        dictionary: {
          p: { tag: 3, childIds: ["text"] },
          text: {
            tag: 1,
            property: encode("entities.RichTextElement.TextProperty", { content: "/ai 你好" }),
          },
        },
      },
    });
    const content = Buffer.from(protobuf.Writer.create().uint32(18).bytes(richText).finish());
    const push = encode("messages.PushMessagesRequest", {
      messages: {
        card: {
          id: "7718021765251026155",
          type: 14,
          fromId: "bot",
          fromType: 2,
          chatId: "10",
          chatType: 2,
          content,
        },
      },
    });
    expect(decodePushMessages(push)).toMatchObject([
      { type: 14, fromId: "bot", content: "/ai 你好", raw: { type: 14, fromType: 2 } },
    ]);
  });

  it.each([
    Buffer.from("{invalid"),
    Buffer.from(JSON.stringify({ config: { summary: { content: "/ai 不应触发" } } })),
    Buffer.from(JSON.stringify({ header: { title: { content: "/ai 不应触发" } } })),
    Buffer.from(
      JSON.stringify({ body: { elements: [{ tag: "button", value: { text: "/ai 不应触发" } }] } }),
    ),
    Buffer.from(
      JSON.stringify({
        body: { elements: [{ tag: "markdown", content: "/ai " + "x".repeat(256 * 1024) }] },
      }),
    ),
    Buffer.from([18, 100, 1]),
  ])("returns no card body for malformed or metadata-only cards", (content) => {
    expect(decodeMessageContent(14, content)).toBe("");
  });

  it("continues decoding other messages after a broken card in the same push", () => {
    const push = encode("messages.PushMessagesRequest", {
      messages: {
        card: { id: "bad", type: 14, content: Buffer.from([18, 100, 1]) },
        text: { id: "ok", type: 4, content: encode("messages.TextContent", { text: "/ai 你好" }) },
      },
    });
    expect(decodePushMessages(push)).toMatchObject([
      { messageId: "bad", content: "" },
      { messageId: "ok", content: "/ai 你好" },
    ]);
  });

  it("builds a text message request and reads the response id", () => {
    const request = encodePutMessageRequest({ chatId: "oc_1", text: "回复内容" });
    expect(request.length).toBeGreaterThan(20);

    const response = encode("messages.PutMessageResponse", {
      message: { id: "om_sent", type: 4, chatId: "oc_1" },
    });
    expect(decodePutMessageResponse(response)).toBe("om_sent");
  });

  it("distinguishes topic, quote and direct message targets", () => {
    const decode = (value: Buffer) =>
      root.lookupType("lark.messages.PutMessageRequest").decode(value) as unknown as Record<
        string,
        unknown
      >;

    expect(decode(encodePutMessageRequest({ chatId: "oc_1", text: "直接发送" }))).toMatchObject({
      rootId: "",
      isReplyInThread: false,
    });
    expect(
      decode(encodePutMessageRequest({ chatId: "oc_1", text: "新话题", rootId: "om_1" })),
    ).toMatchObject({
      rootId: "om_1",
      isReplyInThread: true,
    });
    expect(
      decode(
        encodePutMessageRequest({ chatId: "oc_1", text: "引用", rootId: "om_1", quote: true }),
      ),
    ).toMatchObject({
      rootId: "om_1",
      isReplyInThread: false,
    });
    expect(
      decode(
        encodePutMessageRequest({
          chatId: "oc_1",
          text: "话题内",
          rootId: "om_1",
          threadChat: true,
        }),
      ),
    ).toMatchObject({
      rootId: "om_1",
      isReplyInThread: false,
    });
  });

  it("reads chat and chatter avatars from lookup responses", () => {
    const chats = encode("chats.PullChatsByIdsResponse", {
      chats: {
        oc_1: {
          id: "oc_1",
          name: "测试群",
          type: 2,
          lastMessagePosition: 10,
          openChatId: "oc_open_1",
          avatar: { urls: ["https://example.com/chat.png"] },
        },
        oc_2: {
          id: "oc_2",
          name: "海外群",
          type: 2,
          avatar: { secureUrls: ["https://p1.pstatp.com/origin/v3_0016s_group_avatar"] },
        },
      },
    });
    const decodedChats = decodeChatsResponse(chats);
    expect(decodedChats.find((chat) => chat.id === "oc_1")).toMatchObject({
      name: "测试群",
      openChatId: "oc_open_1",
      avatarUrl: "https://example.com/chat.png",
    });
    expect(decodedChats.find((chat) => chat.id === "oc_2")).toMatchObject({
      avatarUrl:
        "https://s1-imfile.feishucdn.com/static-resource/v1/v3_0016s_group_avatar~?image_size=noop&cut_type=&quality=&format=image&sticker_format=.webp",
    });

    const chatters = encode("chatters.PullChattersByIdsResponse", {
      chatters: {
        "42": {
          id: "42",
          name: "张三",
          avatarImage: { urls: ["https://example.com/user.png"] },
        },
      },
    });
    expect(decodeChattersResponse(chatters)[0]).toMatchObject({
      id: "42",
      name: "张三",
      avatarUrl: "https://example.com/user.png",
    });
  });

  it("encodes IMAGE and FILE PutMessageRequest payloads with required media fields and reply semantics", () => {
    const decodeReq = (bytes: Buffer) => {
      const msgType = root.lookupType("lark.messages.PutMessageRequest");
      return msgType.toObject(msgType.decode(bytes), {
        longs: String,
        enums: Number,
        defaults: false,
      }) as Record<string, unknown>;
    };

    const imageReq = decodeReq(
      encodePutImageMessageRequest({
        chatId: "7246718914305097756",
        imageKey: "img_v3_02abc",
        rootId: "7246718914305097758",
        quote: true,
      }),
    );
    expect(imageReq).toMatchObject({
      type: 5,
      chatId: "7246718914305097756",
      rootId: "7246718914305097758",
      parentId: "7246718914305097758",
      isNotified: true,
      version: 1,
      content: {
        imageKey: "img_v3_02abc",
        cryptoToken: "img_v3_02abc",
      },
    });
    expect(imageReq.isReplyInThread ?? false).toBe(false);

    const fileReq = decodeReq(
      encodePutFileMessageRequest({
        chatId: "7246718914305097756",
        fileKey: "file_v3_02xyz",
        fileName: "report.pdf",
        fileSize: 4096,
        fileMime: "application/pdf",
        rootId: "7246718914305097758",
      }),
    );
    expect(fileReq).toMatchObject({
      type: 3,
      chatId: "7246718914305097756",
      rootId: "7246718914305097758",
      parentId: "7246718914305097758",
      isReplyInThread: true,
      content: {
        fileKey: "file_v3_02xyz",
        fileName: "report.pdf",
        fileSize: "4096",
        fileMime: "application/pdf",
      },
    });
  });

  it("round-trips pan media upload protobuf requests and responses including unsigned crc32 values", () => {
    expect(decodePutFileResponse(encodePutFileResponse("img_v3_uploaded"))).toEqual({
      key: "img_v3_uploaded",
    });

    const createdReq = decodeCreateFileUploadRequest(
      encodeCreateFileUploadRequest({
        fileName: "archive.zip",
        fileSize: 1234567,
      }),
    );
    expect(createdReq).toEqual({ fileType: 1, fileName: "archive.zip", fileSize: "1234567" });

    expect(
      decodeCreateFileUploadResponse(
        encodeCreateFileUploadResponse({
          uploadId: "file_v3_upload_1",
          isSwifted: true,
        }),
      ),
    ).toEqual({ uploadId: "file_v3_upload_1", isSwifted: true });

    // 0xCBF43926 = 3421780262 (> 2^31 - 1)，验证无符号 uint32 不溢出成负数。
    expect(
      decodeUploadFilePartResponse(encodeUploadFilePartResponse({ partId: 2, crc32: 0xcbf43926 })),
    ).toEqual({ partId: 2, crc32: 0xcbf43926 });

    const completeReq = decodeCompleteFileUploadRequest(
      encodeCompleteFileUploadRequest({
        uploadId: "file_v3_upload_1",
        fileName: "archive.zip",
        mime: "application/zip",
        partToCrc32: { 1: 0xcbf43926, 2: 0x12345678 },
      }),
    );
    expect(completeReq).toEqual({
      uploadId: "file_v3_upload_1",
      fileType: 1,
      fileName: "archive.zip",
      mime: "application/zip",
      partToCrc32: { "1": 0xcbf43926, "2": 0x12345678 },
    });

    expect(
      decodeCompleteFileUploadResponse(
        encodeCompleteFileUploadResponse({ code: 0, cryptoToken: "tok_1" }),
      ),
    ).toEqual({ code: 0, cryptoToken: "tok_1" });
    expect(decodeCompleteFileUploadResponse(encodeCompleteFileUploadResponse({ code: 2 }))).toEqual(
      { code: 2, cryptoToken: "" },
    );
  });

  it("round-trips PutTransmitMessageRequest/Response for normal chats and topic threads and decodes chat lastMessageId / enterpriseEmail", () => {
    const directReq = decodePutTransmitMessageRequest(
      encodePutTransmitMessageRequest({
        chatId: "7246718914305097756",
        messageId: "7246718914305097799",
        cid: "cid-fixed-1",
      }),
    );
    expect(directReq).toEqual({
      chatIds: ["7246718914305097756"],
      messageId: "7246718914305097799",
      cids: { "7246718914305097756": "cid-fixed-1" },
      targets: {},
    });

    const threadReq = decodePutTransmitMessageRequest(
      encodePutTransmitMessageRequest({
        chatId: "7246718914305097756",
        messageId: "7246718914305097799",
        threadId: "7246718914305097800",
        cid: "cid-thread-1",
      }),
    );
    expect(threadReq).toEqual({
      chatIds: ["7246718914305097756"],
      messageId: "7246718914305097799",
      cids: { "7246718914305097756": "cid-thread-1" },
      targets: {
        "7246718914305097756": {
          targetType: 2,
          threadIdsCidsMap: { "7246718914305097800": "cid-thread-1" },
        },
      },
    });

    const decodedResp = decodePutTransmitMessageResponse(
      encodePutTransmitMessageResponse({
        messages: {
          "7246718914305097756": { id: "7246718914305097901", chatId: "7246718914305097756" },
        },
        threadMessages: {
          "7246718914305097800": {
            chatId: "7246718914305097756",
            message: { id: "7246718914305097902" },
            failed: false,
            cid: "cid-thread-1",
          },
        },
      }),
    );
    expect(decodedResp).toEqual({
      messages: {
        "7246718914305097756": { id: "7246718914305097901", chatId: "7246718914305097756" },
      },
      threadMessages: {
        "7246718914305097800": {
          chatId: "7246718914305097756",
          messageId: "7246718914305097902",
          failed: false,
          cid: "cid-thread-1",
        },
      },
    });

    const chatsPayload = encode("chats.PullChatsByIdsResponse", {
      chats: {
        "9001": {
          id: "9001",
          name: "机器人私聊",
          type: 1,
          lastMessageId: "7900012",
          openChatId: "oc_dm_1",
        },
      },
    });
    expect(decodeChatsResponse(chatsPayload)[0]).toMatchObject({
      id: "9001",
      lastMessageId: "7900012",
      openChatId: "oc_dm_1",
    });

    const chattersPayload = encode("chatters.PullChattersByIdsResponse", {
      chatters: {
        "42": { id: "42", name: "张三", enterpriseEmail: "zhangsan@corp.com" },
      },
    });
    expect(decodeChattersResponse(chattersPayload)[0]).toMatchObject({
      id: "42",
      email: "zhangsan@corp.com",
    });
  });
});
