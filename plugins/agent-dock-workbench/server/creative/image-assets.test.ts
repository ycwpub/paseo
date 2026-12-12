import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import sharp from "sharp";
import { afterEach, expect, it, vi } from "vitest";
import { ImageAssets } from "./image-assets.js";

const network = vi.hoisted(() => ({ lookup: vi.fn(), get: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup: network.lookup }));
vi.mock("node:https", () => ({ get: network.get }));
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});
const block = {
  key: "1:b0",
  type: "paragraph",
  markdown: "![Actual image](https://fixture.example/image.png)",
  masked: false,
};

function response(status: number, bytes: Buffer) {
  network.get.mockImplementation((_url, _options, receive) => {
    const request = new EventEmitter() as EventEmitter & {
      destroy: (error: Error) => void;
      setTimeout: () => void;
    };
    request.destroy = (error) => {
      request.emit("error", error);
    };
    request.setTimeout = vi.fn();
    queueMicrotask(() => {
      const stream = new PassThrough() as PassThrough & {
        statusCode: number;
        headers: Record<string, string>;
      };
      stream.statusCode = status;
      stream.headers = { "content-type": "image/png" };
      receive(stream);
      stream.end(bytes);
    });
    return request;
  });
}

it("embeds HTTPS images through a pinned address without credentials or redirects", async () => {
  network.lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  response(
    200,
    await sharp({ create: { width: 12, height: 8, channels: 3, background: "#229944" } })
      .png()
      .toBuffer(),
  );
  const assets = new ImageAssets([], "light");
  const [image] = await assets.forBlock(block);
  expect(image).toMatchObject({ width: 12, height: 8 });
  const [url, options] = network.get.mock.calls[0]!;
  expect(url.href).toBe("https://fixture.example/image.png");
  expect(options.headers).toBeUndefined();
  const callback = vi.fn();
  options.lookup("fixture.example", {}, callback);
  expect(callback).toHaveBeenCalledWith(null, "93.184.216.34", 4);
  response(302, Buffer.alloc(0));
  await expect(assets.forBlock(block)).rejects.toThrow("IMAGE_SOURCE_UNAVAILABLE");
});

it("rejects mixed public/private DNS results before any HTTPS request", async () => {
  network.lookup.mockResolvedValue([
    { address: "93.184.216.34", family: 4 },
    { address: "10.0.0.1", family: 4 },
  ]);
  await expect(new ImageAssets([], "light").forBlock(block)).rejects.toThrow("IMAGE_SOURCE_UNSAFE");
  expect(network.get).not.toHaveBeenCalled();
});

it("bounds DNS lookup time instead of hanging export indefinitely", async () => {
  vi.useFakeTimers();
  network.lookup.mockImplementation(() => new Promise(() => {}));
  let error = "";
  void new ImageAssets([], "light").forBlock(block).catch((value: Error) => {
    error = value.message;
  });
  await vi.advanceTimersByTimeAsync(5001);
  expect(error).toBe("IMAGE_SOURCE_TIMEOUT");
  expect(network.get).not.toHaveBeenCalled();
});
