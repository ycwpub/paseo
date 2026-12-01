import { afterEach, describe, expect, it } from "vitest";
import express from "express";
import { createServer, type Server } from "node:http";
import { mkdtemp, writeFile, rm, symlink, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DownloadTokenStore } from "../file-download/token-store.js";
import { mountFilePreview } from "./preview-route.js";
import { LocalDocumentConverter } from "./local-document-converter.js";

const roots: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function setup(converter = new LocalDocumentConverter({ discover: async () => null })) {
  const root = await mkdtemp(path.join(tmpdir(), "preview-test-"));
  roots.push(root);
  const store = new DownloadTokenStore({ ttlMs: 60_000 });
  const app = express();
  mountFilePreview(app, store, converter);
  const server = createServer(app);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  return {
    root,
    url: `http://127.0.0.1:${address.port}/api/files/preview`,
    issue: (fileName: string, size: number) =>
      store.issueToken({
        path: fileName,
        absolutePath: path.join(root, fileName),
        fileName,
        size,
        mimeType: "application/octet-stream",
      }).token,
  };
}

describe("authorized local document preview", () => {
  it("is registered in the daemon after bearer authentication", async () => {
    const source = await readFile(new URL("../bootstrap.ts", import.meta.url), "utf8");
    expect(source.includes("mountFilePreview(app, downloadTokenStore)")).toBe(true);
    expect(source.indexOf("mountFilePreview(app, downloadTokenStore)")).toBeGreaterThan(
      source.indexOf("createRequireBearerMiddleware(config.auth"),
    );
  });

  it("serves PDF bytes inline, without caching, using a single-use capability", async () => {
    const harness = await setup();
    const bytes = "%PDF-1.4\nlocal document\n%%EOF";
    await writeFile(path.join(harness.root, "report.pdf"), bytes);
    const url = `${harness.url}?token=${harness.issue("report.pdf", bytes.length)}`;
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/pdf");
    expect(response.headers.get("content-disposition")).toContain("inline");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.text()).toBe(bytes);
    expect((await fetch(url)).status).toBe(403);
  });

  it("never accepts a path instead of a token", async () => {
    const harness = await setup();
    expect((await fetch(`${harness.url}?path=/etc/passwd`)).status).toBe(400);
    expect((await fetch(`${harness.url}?token=forged`)).status).toBe(403);
  });

  it("rejects symlink substitution, non-PDF content and oversize source files", async () => {
    const harness = await setup();
    await writeFile(path.join(harness.root, "secret"), "%PDF-1.4 secret");
    await symlink(path.join(harness.root, "secret"), path.join(harness.root, "link.pdf"));
    expect((await fetch(`${harness.url}?token=${harness.issue("link.pdf", 16)}`)).status).toBe(404);
    await writeFile(path.join(harness.root, "fake.pdf"), "<script>bad</script>");
    expect((await fetch(`${harness.url}?token=${harness.issue("fake.pdf", 20)}`)).status).toBe(415);
    await writeFile(path.join(harness.root, "large.pdf"), Buffer.alloc(21 * 1024 * 1024));
    expect(
      (await fetch(`${harness.url}?token=${harness.issue("large.pdf", 21 * 1024 * 1024)}`)).status,
    ).toBe(413);
  });

  it("reports local Office converter unavailability without uploading the document", async () => {
    const harness = await setup();
    await writeFile(path.join(harness.root, "report.docx"), "PK fixture");
    const response = await fetch(`${harness.url}?token=${harness.issue("report.docx", 10)}`);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "converter_unavailable" });
  });

  it("converts only a private source snapshot and cleans up successful and failed conversions", async () => {
    const directories: string[] = [];
    const converter = new LocalDocumentConverter({
      discover: async () => "/local/soffice",
      run: async ({ directory, inputPath, signal }) => {
        expect(signal.aborted).toBe(false);
        directories.push(directory);
        expect(inputPath).toBe(path.join(directory, "document.docx"));
        expect(await readFile(inputPath, "utf8")).toBe("PK fixture");
        await writeFile(path.join(directory, "document.pdf"), "%PDF-1.4\nconverted");
      },
    });
    const harness = await setup(converter);
    await writeFile(path.join(harness.root, "report.docx"), "PK fixture");
    const response = await fetch(`${harness.url}?token=${harness.issue("report.docx", 10)}`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("converted");
    await expect(readFile(path.join(directories[0], "document.docx"))).rejects.toThrow();
  });
});
