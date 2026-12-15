import { readFileSync } from "node:fs";
import { once } from "node:events";
import type { Readable } from "node:stream";
import protobuf from "protobufjs";
import { expect, test } from "vitest";
import { LarkProtocolClient } from "./client.js";
import { encodePacket } from "./proto.js";
import { getRegion } from "./region.js";
import type { LarkRegionName } from "../types.js";

const root = protobuf.parse(readFileSync(new URL("./lark.proto", import.meta.url), "utf8"), {
  keepCase: true,
}).root;
const messageId = "7707449809967303948";
const imageKey = "image:img_v3_02fixture";
interface Source {
  id: string;
  fromId: string;
  fromType: number;
  status: number;
  type: number;
  content: Uint8Array;
}
function source(body: object = { image: { key: imageKey } }): Source {
  return {
    id: messageId,
    fromId: "self",
    fromType: 1,
    status: 1,
    type: 2,
    content: Buffer.from(JSON.stringify(body)),
  };
}
interface Request {
  url: string;
  init: RequestInit;
}
function harness(regionName: LarkRegionName = "feishu") {
  const region = getRegion(regionName);
  const requests: Request[] = [];
  const state = {
    sources: [source()],
    lookup: async () => {},
    download: async (_request: Request) => new Response("image-bytes"),
  };
  const fetcher: typeof fetch = async (input, init = {}) => {
    const url = String(input);
    if (url === region.gatewayUrl) {
      await state.lookup();
      const schema = root.lookupType("messages.PullMessagesByIdsResponse");
      const messages = Object.fromEntries(state.sources.map((item) => [item.id, item]));
      return new Response(
        new Uint8Array(
          encodePacket({
            payloadType: 1,
            cmd: Number(new Headers(init.headers).get("x-command")),
            payload: Buffer.from(schema.encode(schema.create({ messages })).finish()),
          }),
        ),
      );
    }
    const request = { url, init };
    requests.push(request);
    return state.download(request);
  };
  const client = new LarkProtocolClient({
    credentials: {
      region: regionName,
      cookies: { session: "personal-cookie" },
      savedAt: 1,
      userId: "self",
      deviceId: "device",
      appKey: "app",
      csrfToken: "csrf",
      webAppId: "161471",
    },
    fetcher,
  });
  return { client, state, requests, region };
}
async function read(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString();
}

test.each(["feishu", "lark"] as const)(
  "key-only image uses the verified personal image URL and own %s cookies",
  async (region) => {
    const h = harness(region);
    const stream = await h.client.downloadResource({ messageId, key: imageKey, type: "image" });
    expect(await read(stream)).toBe("image-bytes");
    expect(h.requests.map((request) => request.url)).toEqual([
      `${h.region.fileHost}/api/image/keys/img_v3_02fixture?message_id=${messageId}`,
    ]);
    expect(h.requests[0].init.redirect).toBe("manual");
    expect(new Headers(h.requests[0].init.headers).get("cookie")).toBe("session=personal-cookie");
  },
);

test("downloads an image sent by another human in a viewable chat", async () => {
  const h = harness();
  h.state.sources = [{ ...source(), fromId: "other-user" }];
  const stream = await h.client.downloadResource({ messageId, key: imageKey, type: "image" });
  expect(await read(stream)).toBe("image-bytes");
});

test("stop during asynchronous source lookup prevents the old account download", async () => {
  const h = harness();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.state.lookup = () => gate;
  const download = h.client.downloadResource({ messageId, key: imageKey, type: "image" });
  h.client.stop();
  release();
  await expect(download).rejects.toThrow("个人账号连接已停止");
  expect(h.requests).toEqual([]);
});

test("stop while HTTP completes cancels the body instead of returning a stale stream", async () => {
  const h = harness();
  let cancelled = false;
  h.state.download = async () => {
    h.client.stop();
    return new Response(
      new ReadableStream({
        cancel: () => {
          cancelled = true;
        },
      }),
    );
  };
  await expect(
    h.client.downloadResource({ messageId, key: imageKey, type: "image" }),
  ).rejects.toThrow("个人账号连接已停止");
  expect(cancelled).toBe(true);
  expect(h.requests[0].init.signal?.aborted).toBe(true);
});

test("stop after a stream is returned rejects consumption and cancels the body", async () => {
  const h = harness();
  let cancelled = false;
  h.state.download = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(Buffer.from("stale"));
        },
        cancel() {
          cancelled = true;
        },
      }),
    );
  const stream = await h.client.downloadResource({ messageId, key: imageKey, type: "image" });
  h.client.stop();
  await expect(read(stream)).rejects.toThrow("个人账号连接已停止");
  expect(cancelled).toBe(true);
});

test("an already cancelled request does not look up or download a resource", async () => {
  const h = harness();
  const controller = new AbortController();
  controller.abort(new Error("个人附件下载已取消"));
  const request = { messageId, key: imageKey, type: "image" as const, signal: controller.signal };
  await expect(h.client.downloadResource(request)).rejects.toThrow("个人附件下载已取消");
  expect(h.requests).toEqual([]);
});

test("malformed trusted source URLs fail closed instead of being normalized", async () => {
  const h = harness();
  h.state.sources = [
    source({ image: { key: imageKey, url: `${h.region.fileHost}/unsafe\npath` } }),
  ];
  await expect(
    h.client.downloadResource({ messageId, key: imageKey, type: "image" }),
  ).rejects.toThrow("个人附件下载地址无效");
  expect(h.requests).toEqual([]);
});

test("HTTP rejection cancels the unused response body", async () => {
  const h = harness();
  let cancelled = false;
  h.state.download = async () =>
    new Response(
      new ReadableStream({
        cancel() {
          cancelled = true;
        },
      }),
      { status: 302, headers: { location: "https://example.com" } },
    );
  await expect(
    h.client.downloadResource({ messageId, key: imageKey, type: "image" }),
  ).rejects.toThrow("个人附件下载失败（HTTP 302）");
  expect(cancelled).toBe(true);
  expect(h.requests).toHaveLength(1);
});

test("stop discards already buffered bytes from the old account stream", async () => {
  const h = harness();
  const stream = await h.client.downloadResource({ messageId, key: imageKey, type: "image" });
  await once(stream, "readable");
  h.client.stop();
  await expect(read(stream)).rejects.toThrow("个人账号连接已停止");
});
