import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, writeFile, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalDocumentConverter, DOCUMENT_PREVIEW_MAX_BYTES } from "./local-document-converter.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function source() {
  const root = await mkdtemp(path.join(tmpdir(), "converter-test-"));
  roots.push(root);
  const absolutePath = path.join(root, "input.docx");
  await writeFile(absolutePath, "PK source");
  return { absolutePath, fileName: "input.docx", signal: new AbortController().signal };
}

describe("bounded document conversion", () => {
  it("kills timed-out work, deletes private snapshots, and releases capacity", async () => {
    let directory = "";
    const converter = new LocalDocumentConverter({
      discover: async () => "/test/soffice",
      timeoutMs: 40,
      run: async (input) => {
        directory = input.directory;
        expect((await stat(input.inputPath)).mode & 0o777).toBe(0o600);
        await new Promise<void>((resolve, reject) => {
          input.signal.addEventListener("abort", () => reject(input.signal.reason), { once: true });
        });
      },
    });
    const input = await source();
    await expect(converter.preview(input)).rejects.toMatchObject({
      code: "conversion_timeout",
      status: 408,
    });
    await expect(stat(directory)).rejects.toThrow();
    await expect(converter.preview(input)).rejects.toMatchObject({ code: "conversion_timeout" });
  });

  it("limits concurrent converters to two and aborts both on cancellation", async () => {
    let started = 0;
    const converter = new LocalDocumentConverter({
      discover: async () => "/test/soffice",
      run: async ({ signal }) => {
        started++;
        await new Promise<void>((resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      },
    });
    const input = await source();
    const abort = new AbortController();
    const runs = [
      converter.preview({ ...input, signal: abort.signal }),
      converter.preview({ ...input, signal: abort.signal }),
    ];
    const result = Promise.allSettled(runs);
    await expect(converter.preview(input)).rejects.toMatchObject({ code: "busy", status: 429 });
    await expect.poll(() => started).toBe(2);
    abort.abort();
    expect((await result).every((value) => value.status === "rejected")).toBe(true);
  });

  it("cleans failed conversions and rejects oversized output", async () => {
    const directories: string[] = [];
    const input = await source();
    const failed = new LocalDocumentConverter({
      discover: async () => "/test/soffice",
      run: async ({ directory }) => {
        directories.push(directory);
        throw new Error("bad document");
      },
    });
    await expect(failed.preview(input)).rejects.toMatchObject({ code: "conversion_failed" });
    const oversized = new LocalDocumentConverter({
      discover: async () => "/test/soffice",
      run: async ({ directory }) => {
        directories.push(directory);
        await writeFile(
          path.join(directory, "document.pdf"),
          Buffer.alloc(DOCUMENT_PREVIEW_MAX_BYTES + 1),
        );
      },
    });
    await expect(oversized.preview(input)).rejects.toMatchObject({
      code: "too_large",
      status: 413,
    });
    for (const directory of directories)
      await expect(readFile(path.join(directory, "document.docx"))).rejects.toThrow();
  });

  it("disables all macro execution and blocks untrusted links in the isolated profile", async () => {
    const input = await source();
    const executable = path.join(path.dirname(input.absolutePath), "soffice");
    await writeFile(
      executable,
      `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const profile = new URL(process.argv.find((arg) => arg.startsWith("-env:UserInstallation=")).split("=")[1]);
const config = fs.readFileSync(new URL("registrymodifications.xcu", profile.href + "/"), "utf8");
fs.writeFileSync(path.join(process.cwd(), "document.pdf"), "%PDF-1.4\\n" + config);
`,
      { mode: 0o700 },
    );
    const converter = new LocalDocumentConverter({ discover: async () => executable });
    const result = await converter.preview(input);
    expect(result.toString()).toContain(
      'oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value>',
    );
    expect(result.toString()).toContain(
      'oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value>',
    );
    expect(result.toString()).not.toContain('oor:name="UpdateLink"');
  });
});
