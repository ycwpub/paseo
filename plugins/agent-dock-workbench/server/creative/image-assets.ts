import { open, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { get } from "node:https";
import { createRequire } from "node:module";
import sharp from "sharp";
import type {
  PluginBrowser as Browser,
  PluginBrowserPage as Page,
  PluginChromium,
} from "@getpaseo/plugin/server";
import { mermaidRuntimeHtml } from "./host-mermaid-runtime.gen.js";
import type { ImageBlock } from "../../shared/creative.js";
import { imageMarkdown } from "./markdown.js";

const MAX_BYTES = 4 * 1024 * 1024;
const blocked = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["192.0.0.0", 24],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const)
  blocked.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
  ["2001:db8::", 32],
] as const)
  blocked.addSubnet(address, prefix, "ipv6");
function publicAddress(address: string) {
  const family = isIP(address);
  // BlockList applies mapped IPv6 subnets to IPv4 too; reject mapped strings separately.
  return (
    !!family &&
    !/^::ffff:/i.test(address) &&
    !blocked.check(address, family === 4 ? "ipv4" : "ipv6")
  );
}

async function imageAddresses(hostname: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      lookup(hostname, { all: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("IMAGE_SOURCE_TIMEOUT")), 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function remoteImage(source: string): Promise<Buffer> {
  const url = new URL(source);
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443"))
    throw new Error("IMAGE_SOURCE_UNSAFE");
  const addresses = await imageAddresses(url.hostname);
  if (!addresses.length || addresses.some(({ address }) => !publicAddress(address)))
    throw new Error("IMAGE_SOURCE_UNSAFE");
  // Pin the validated address; no redirects, cookies or authorization are sent.
  let deadline: ReturnType<typeof setTimeout> | undefined;
  return new Promise<Buffer>((resolve, reject) => {
    const address = addresses[0]!;
    const request = get(
      url,
      { lookup: (_host, _options, callback) => callback(null, address.address, address.family) },
      (response) => {
        if (
          response.statusCode !== 200 ||
          !response.headers["content-type"]?.startsWith("image/")
        ) {
          response.destroy();
          reject(new Error("IMAGE_SOURCE_UNAVAILABLE"));
          return;
        }
        let size = 0;
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) request.destroy(new Error("IMAGE_ASSET_LIMIT"));
          else chunks.push(chunk);
        });
        response.on("end", () => resolve(Buffer.concat(chunks)));
        response.on("error", reject);
      },
    );
    deadline = setTimeout(() => request.destroy(new Error("IMAGE_SOURCE_TIMEOUT")), 5000);
    request.setTimeout(5000, () => request.destroy(new Error("IMAGE_SOURCE_TIMEOUT")));
    request.on("error", reject);
  }).finally(() => clearTimeout(deadline));
}

export interface RasterAsset {
  png: Buffer;
  width: number;
  height: number;
  mermaid?: boolean;
}
function sourceAttribute(token: ReturnType<typeof imageMarkdown.parse>[number]) {
  if (token.type === "image") return token.attrGet("src");
  if (token.type === "link_open") return token.attrGet("href");
  return undefined;
}
function imageSources(block: ImageBlock) {
  const sources = new Set<string>();
  for (const token of imageMarkdown.parse(block.markdown, {})) {
    for (const child of token.children ?? []) {
      const source = sourceAttribute(child);
      if (
        source &&
        (child.type === "image" || /\.(?:png|jpe?g|webp|gif|svg)(?:[?#]|$)/i.test(source))
      )
        sources.add(source);
      if (child.type === "text")
        for (const match of child.content.matchAll(
          /file:\/\/\/[^\s<>"'`]+\.(?:png|jpe?g|webp|gif|svg)/gi,
        ))
          sources.add(match[0]);
    }
  }
  return sources;
}
export class ImageAssets {
  private browser?: Browser;
  private page?: Page;
  private count = 0;
  private bytes = 0;
  constructor(
    private roots: string[],
    private appearance: "light" | "dark",
    private resourceDirectory?: string,
  ) {}
  async close() {
    await this.browser?.close();
  }
  async forBlock(block: ImageBlock, sourceBlock: ImageBlock = block): Promise<RasterAsset[]> {
    if (block.masked) return [];
    const tokens = imageMarkdown.parse(block.markdown, {});
    const result: RasterAsset[] = [];
    for (const token of tokens) {
      if (token.type === "fence" && token.info.trim().split(/\s/)[0] === "mermaid") {
        if (++this.count > 40 || token.content.length > 20000) throw new Error("IMAGE_ASSET_LIMIT");
        result.push(await this.diagram(token.content));
      }
    }
    for (const source of imageSources(sourceBlock)) {
      if (++this.count > 40) throw new Error("IMAGE_ASSET_LIMIT");
      if (source.includes("[已") || source.includes("%5B%E5%B7%B2")) continue;
      const bytes = await this.load(source);
      if ((this.bytes += bytes.length) > 12 * 1024 * 1024) throw new Error("IMAGE_ASSET_LIMIT");
      result.push(await this.raster(bytes));
    }
    return result;
  }
  private async load(source: string): Promise<Buffer> {
    if (/^https?:/i.test(source)) return remoteImage(source);
    if (source.startsWith("data:")) {
      const match = /^data:image\/(?:png|jpeg|webp|gif|svg\+xml);base64,([A-Za-z0-9+/=]+)$/.exec(
        source,
      );
      if (!match || match[1]!.length > (MAX_BYTES * 4) / 3 + 4)
        throw new Error("IMAGE_ASSET_LIMIT");
      return Buffer.from(match[1]!, "base64");
    }
    const local = source.startsWith("file:") ? fileURLToPath(source) : decodeURIComponent(source);
    if (/^[a-z][a-z\d+.-]*:/i.test(local) || local.includes("\0") || !this.roots.length)
      throw new Error("IMAGE_SOURCE_UNSAFE");
    const candidate = await realpath(path.resolve(this.roots[0]!, local));
    const roots = await Promise.all(
      this.roots
        .filter((root) => path.resolve(root) !== path.parse(path.resolve(root)).root)
        .map((root) => realpath(root)),
    );
    if (
      !roots.some((root) => {
        const relative = path.relative(root, candidate);
        return (
          relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
        );
      })
    )
      throw new Error("IMAGE_SOURCE_OUTSIDE_SESSION");
    const handle = await open(candidate, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error("IMAGE_ASSET_LIMIT");
      const buffer = Buffer.alloc(stat.size + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead > MAX_BYTES || bytesRead > stat.size) throw new Error("IMAGE_ASSET_LIMIT");
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }
  private async raster(bytes: Buffer): Promise<RasterAsset> {
    if (bytes.length > MAX_BYTES) throw new Error("IMAGE_ASSET_LIMIT");
    const head = bytes.toString("utf8");
    if (
      /<svg[\s>]/i.test(head) &&
      /<!ENTITY|<!DOCTYPE|<script|<foreignObject|@import|url\(\s*["']?(?!#|data:)|(?:href|src)\s*=\s*["'](?!#|data:)/i.test(
        head,
      )
    )
      throw new Error("IMAGE_SVG_UNSAFE");
    const image = sharp(bytes, { limitInputPixels: 8000000, animated: false });
    const meta = await image.metadata();
    if (!["png", "jpeg", "webp", "gif", "svg"].includes(meta.format ?? ""))
      throw new Error("IMAGE_FORMAT_UNSUPPORTED");
    const { data, info } = await image
      .resize({ width: 1200, height: 1200, fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer({ resolveWithObject: true });
    if ((this.bytes += data.length) > 16 * 1024 * 1024) throw new Error("IMAGE_ASSET_LIMIT");
    return { png: data, width: info.width, height: info.height };
  }
  private async diagram(source: string): Promise<RasterAsset> {
    if (!this.page) {
      try {
        // Server-only lazy load keeps Playwright's filesystem globals out of the plugin bundle.
        const { chromium } = createRequire(
          path.join(this.resourceDirectory ?? process.cwd(), "package.json"),
        )("playwright") as { chromium: PluginChromium };
        this.browser = await chromium.launch({ headless: true, timeout: 10000 });
        const context = await this.browser.newContext({
          viewport: { width: 1200, height: 1200 },
          serviceWorkers: "block",
        });
        await context.route("**/*", (route) => route.abort());
        this.page = await context.newPage();
        this.page.setDefaultTimeout(10000);
        await this.page.setContent(mermaidRuntimeHtml);
      } catch {
        throw new Error("IMAGE_MERMAID_RUNTIME_UNAVAILABLE");
      }
    }
    const page = this.page;
    await page.evaluate(() => {
      const target = window as unknown as {
        ReactNativeWebView: unknown;
        __creativeDiagram: unknown;
      };
      target.__creativeDiagram = null;
      target.ReactNativeWebView = {
        postMessage: (message: string) => {
          target.__creativeDiagram = JSON.parse(message);
        },
      };
    });
    const request = JSON.stringify({
      type: "render",
      revision: this.count,
      source,
      colorScheme: this.appearance,
      interactive: false,
    }).replace(/<\/script/gi, "<\\/script");
    await page.evaluate((message) => {
      (
        window as unknown as { __PASEO_MERMAID_RUNTIME_RECEIVE__: (message: unknown) => void }
      ).__PASEO_MERMAID_RUNTIME_RECEIVE__(JSON.parse(message));
    }, request);
    await page.waitForFunction(() =>
      ["rendered", "renderError"].includes(
        (window as unknown as { __creativeDiagram: { type?: string } | null }).__creativeDiagram
          ?.type ?? "",
      ),
    );
    const message = await page.evaluate(
      () =>
        (
          window as unknown as {
            __creativeDiagram: { type: string; width: number; height: number };
          }
        ).__creativeDiagram,
    );
    if (message.type !== "rendered") throw new Error("IMAGE_MERMAID_INVALID");
    if (message.width * message.height > 8000000 || message.width > 4000 || message.height > 4000)
      throw new Error("IMAGE_DIMENSION_LIMIT");
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    const png = await page.locator("#diagram svg").screenshot({ type: "png" });
    return { ...(await this.raster(png)), mermaid: true };
  }
}
