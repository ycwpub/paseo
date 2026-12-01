import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { discoverLibreOffice, LocalDocumentConverter } from "./local-document-converter.js";

const enabled = process.env.PASEO_TEST_LOCAL_OFFICE === "1";
describe.skipIf(!enabled)("real local LibreOffice conversion", () => {
  let root: string;
  const converter = new LocalDocumentConverter();
  beforeAll(async () => {
    expect(await discoverLibreOffice()).toBeTruthy();
    root = await mkdtemp(path.join(tmpdir(), "paseo-office-evidence-"));
    await promisify(execFile)("python3", [
      fileURLToPath(new URL("./fixtures/create-office-fixtures.py", import.meta.url)),
      root,
    ]);
  });
  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });
  for (const extension of ["docx", "xlsx", "pptx"]) {
    it(`converts a real ${extension.toUpperCase()} fixture into a nonempty PDF locally`, async () => {
      const fileName = `report.${extension}`;
      const input = path.join(root, fileName);
      expect((await stat(input)).size).toBeGreaterThan(200);
      const pdf = await converter.preview({
        absolutePath: input,
        fileName,
        signal: new AbortController().signal,
      });
      expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
      expect(pdf.byteLength).toBeGreaterThan(1000);
      expect(/\/Type\s*\/Page\b/.test(pdf.toString("latin1"))).toBe(true);
      // Opt-in evidence output, separate from the cleaned private conversion directory.
      const evidence = process.env.PASEO_OFFICE_EVIDENCE_DIR;
      if (evidence) await writeFile(path.join(evidence, `${extension}.pdf`), pdf);
      console.log(
        JSON.stringify({
          extension,
          sourceBytes: (await stat(input)).size,
          pdfBytes: pdf.length,
          local: true,
        }),
      );
    }, 40_000);
  }
});
