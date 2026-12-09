import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import pino from "pino";
import photon from "@silvia-odwyer/photon-node";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { prepareLarkSourceAttachments, withLarkImagePrompt } from "./lark-source-attachments.js";
import { larkApiResultError } from "./lark-api-request.js";
import { resolveAgentPrompt } from "../../agent/prompt-attachments.js";
import { MAX_IMAGE_DIMENSION } from "../../agent/preprocess-image.js";
import { readImageDimensions } from "../../agent/image-dimensions.js";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "lark-source-images-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  "base64",
);
const config = { appId: "cli_source" } as StoredLarkChannelConfig;
function event(patch: Partial<NormalizedLarkMessageEvent> = {}): NormalizedLarkMessageEvent {
  return {
    eventId: "evt_image",
    messageId: "om_image",
    chatId: "oc_private",
    chatType: "p2p",
    messageType: "image",
    threadId: null,
    rootMessageId: null,
    openId: "ou_peer",
    unionId: null,
    displayName: "Peer",
    topicName: "Image",
    text: "[图片1]",
    createTime: Date.now(),
    mentions: [],
    ...patch,
  };
}
function harness() {
  const botRead = vi.fn(async () => {
    throw new Error("Bot cannot read source private resources");
  });
  const userRead = vi.fn(async () => Readable.from([png]));
  const sourceRead = vi.fn(async () => ({
    message_id: "om_image",
    chat_id: "oc_private",
    msg_type: "image",
    sender: { id: "ou_peer", id_type: "open_id", sender_type: "user" },
    body: { content: JSON.stringify({ image_key: "img_original" }) },
  }));
  const adapter = {
    downloadResource: botRead,
    downloadResourceAsUser: userRead,
    getMessageAsUser: sourceRead,
  } as unknown as LarkChannelClientAdapter;
  const authorize = vi.fn(async () => "user-token");
  return {
    botRead,
    userRead,
    sourceRead,
    authorize,
    input: {
      paseoHome: home,
      config,
      adapter,
      logger: pino({ level: "silent" }),
      userIdentity: { openId: "ou_authorized", getAccessToken: authorize },
    },
  };
}

test("hydrates a missing private image by source ID and dispatches its actual bytes", async () => {
  const h = harness();
  const result = await prepareLarkSourceAttachments({ ...h.input, event: event() });
  expect(h.sourceRead).toHaveBeenCalledWith(config, "om_image", "user-token");
  expect(h.userRead).toHaveBeenCalledWith(
    config,
    "om_image",
    "img_original",
    "image",
    "user-token",
  );
  expect(h.botRead).not.toHaveBeenCalled();
  expect(result.event.resources).toEqual([
    { type: "image", key: "img_original", name: "img_original.jpg" },
  ]);
  expect(await readFile(result.attachments[0]!.path)).toEqual(png);
  expect((await stat(result.attachments[0]!.path)).mode & 0o777).toBe(0o600);
  expect(withLarkImagePrompt("Identify this image", result.images)).toEqual([
    { type: "text", text: "Identify this image" },
    { type: "image", data: png.toString("base64"), mimeType: "image/png" },
  ]);
});

test("uses event resources directly and preserves two same-name images independently", async () => {
  const h = harness();
  const result = await prepareLarkSourceAttachments({
    ...h.input,
    event: event({
      messageType: "post",
      text: "Compare these images [图片1] [图片2]",
      resources: [
        { type: "image", key: "img_a", name: "same.png" },
        { type: "image", key: "img_b", name: "same.png" },
      ],
    }),
  });
  expect(h.sourceRead).not.toHaveBeenCalled();
  expect(result.images).toHaveLength(2);
  expect(new Set(result.attachments.map((item) => item.path)).size).toBe(2);
  expect(result.statuses.map((item) => item.status)).toEqual(["downloaded", "downloaded"]);
});

test("keeps source images readable when rebuilt from durable queued attachments", async () => {
  const h = harness();
  const result = await prepareLarkSourceAttachments({ ...h.input, event: event() });
  expect(result.uploadedImages).toHaveLength(1);
  const restored = await resolveAgentPrompt({
    paseoHome: home,
    text: "Read queued image",
    attachments: result.uploadedImages.map((image) => ({
      id: image.id,
      path: image.path,
      fileName: image.fileName,
      mimeType: image.mimeType,
      size: image.size,
      type: "uploaded_file",
      role: "image",
    })),
  });
  expect(restored.prompt).toEqual([
    { type: "text", text: "Read queued image" },
    { type: "image", data: png.toString("base64"), mimeType: "image/png" },
  ]);
});

test("clamps native model image dimensions while preserving original relay bytes", async () => {
  const width = 3000;
  const height = 100;
  const image = new photon.PhotonImage(new Uint8Array(width * height * 4).fill(255), width, height);
  let original: Buffer;
  try {
    original = Buffer.from(image.get_bytes());
  } finally {
    image.free();
  }
  const h = harness();
  h.userRead.mockImplementationOnce(async () => Readable.from([original]));
  const result = await prepareLarkSourceAttachments({ ...h.input, event: event() });
  const modelImage = result.images[0]!;
  expect(modelImage.type).toBe("image");
  if (modelImage.type !== "image") throw new Error("Native image missing");
  const dimensions = readImageDimensions(Buffer.from(modelImage.data, "base64"));
  expect(dimensions?.width).toBeLessThanOrEqual(MAX_IMAGE_DIMENSION);
  expect(dimensions?.height).toBeLessThanOrEqual(MAX_IMAGE_DIMENSION);
  expect(await readFile(result.attachments[0]!.path)).toEqual(original);
  expect(result.uploadedImages[0]!.size).toBe(original.length);
});

test.each(["bytes", "dimensions"] as const)(
  "rejects private images outside Lark upload %s limits before model dispatch",
  async (limit) => {
    const width = limit === "dimensions" ? 12001 : 1;
    const image = new photon.PhotonImage(new Uint8Array(width * 4).fill(255), width, 1);
    let bytes: Buffer;
    try {
      bytes = Buffer.from(image.get_bytes());
    } finally {
      image.free();
    }
    if (limit === "bytes") bytes = Buffer.concat([bytes, Buffer.alloc(10_000_001 - bytes.length)]);
    const h = harness();
    h.userRead.mockImplementationOnce(async () => Readable.from([bytes]));
    await expect(prepareLarkSourceAttachments({ ...h.input, event: event() })).rejects.toThrow(
      limit === "bytes" ? /图片.*转发.*10 MB/u : /图片.*转发.*12000/u,
    );
  },
);

test("fails a pure image explicitly when user permission denies download", async () => {
  const h = harness();
  h.userRead.mockRejectedValueOnce(
    larkApiResultError({ code: 99991679, msg: "permission denied" }),
  );
  await expect(prepareLarkSourceAttachments({ ...h.input, event: event() })).rejects.toThrow(
    /图片.*读取失败.*99991679/u,
  );
  expect(h.botRead).not.toHaveBeenCalled();
});

test("does not turn an unavailable source message into an empty image answer", async () => {
  const h = harness();
  h.sourceRead.mockResolvedValueOnce(null as never);
  await expect(prepareLarkSourceAttachments({ ...h.input, event: event() })).rejects.toThrow(
    /源消息.*不可用/u,
  );
  expect(h.userRead).not.toHaveBeenCalled();
});

test("rejects a source message from a different chat before any download", async () => {
  const h = harness();
  h.sourceRead.mockResolvedValueOnce({
    message_id: "om_image",
    chat_id: "oc_other",
    msg_type: "image",
    body: { content: JSON.stringify({ image_key: "img_other" }) },
  } as never);
  await expect(prepareLarkSourceAttachments({ ...h.input, event: event() })).rejects.toThrow(
    /源消息.*身份/u,
  );
  expect(h.userRead).not.toHaveBeenCalled();
});

test("gates a revoked user before source reads or cached image reuse", async () => {
  const h = harness();
  await prepareLarkSourceAttachments({ ...h.input, event: event() });
  h.sourceRead.mockClear();
  h.userRead.mockClear();
  h.authorize.mockRejectedValueOnce(new Error("User authorization revoked"));
  await expect(prepareLarkSourceAttachments({ ...h.input, event: event() })).rejects.toThrow(
    "User authorization revoked",
  );
  expect(h.sourceRead).not.toHaveBeenCalled();
  expect(h.userRead).not.toHaveBeenCalled();
});

test.each(["empty", "unsupported", "oversize"] as const)(
  "rejects %s image bytes instead of passing misleading image blocks",
  async (kind) => {
    const h = harness();
    const cases = {
      empty: { bytes: Buffer.alloc(0), error: /图片.*为空/u },
      unsupported: { bytes: Buffer.from("not an image"), error: /图片.*格式/u },
      oversize: { bytes: Buffer.alloc(20 * 1024 * 1024 + 1), error: /图片.*上限/u },
    };
    const { bytes, error } = cases[kind];
    h.userRead.mockImplementationOnce(async () => Readable.from([bytes]));
    await expect(prepareLarkSourceAttachments({ ...h.input, event: event() })).rejects.toThrow(
      error,
    );
  },
);

test("keeps a normal bot resource failure visible in attachment status", async () => {
  const h = harness();
  const result = await prepareLarkSourceAttachments({
    ...h.input,
    userIdentity: undefined,
    event: event({ chatType: "group", resources: [{ type: "image", key: "img", name: "a.png" }] }),
  });
  expect(result.attachments).toEqual([]);
  expect(result.statuses).toEqual([
    expect.objectContaining({ key: "img", type: "image", status: "failed" }),
  ]);
});
