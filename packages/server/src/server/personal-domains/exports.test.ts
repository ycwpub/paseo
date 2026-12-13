import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { DOMParser } from "@xmldom/xmldom";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { PersonalDomains, personalDomainSchemas } from "./index.js";
import type { DomainPrincipal } from "../../../../protocol/src/personal-domains.js";

const p: DomainPrincipal = {
  ownerId: "alice",
  actorId: "alice",
  scope: "personal",
  permissions: ["domains.read", "domains.write"],
};
let db: DaemonDatabase;
let directory: string;
let service: PersonalDomains;
const at = "2026-12-12T12:00:00.000Z";
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "domain-office-"));
  db = openDaemonDatabase({
    path: join(directory, "state.db"),
    modules: personalDomainSchemas,
    logger: createTestLogger(),
  });
  service = new PersonalDomains(db, { now: () => at });
  service.books.create(p, {
    id: "book",
    expectedVersion: 0,
    title: "Facts & <values>",
    kind: "factbook",
    selfWrite: false,
  });
  for (const [id, value] of [
    ["code", { type: "text", value: "00123" }],
    ["formula", { type: "text", value: "=SUM(A1:A2)" }],
    ["number", { type: "number", value: 12.5 }],
    ["boolean", { type: "boolean", value: true }],
    ["large", { type: "number", value: 9007199254740991 }],
    ["unicode", { type: "text", value: "北京 & <home>\nSecond line" }],
  ] as const) {
    service.books.writeFact(p, {
      id,
      expectedVersion: 0,
      bookId: "book",
      slot: id,
      value,
      validFrom: at,
      expiresAt: null,
      supersedesId: null,
    });
  }
});
afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});
const wordNS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const sheetNS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
async function unpack(bytes: Uint8Array, format: "docx" | "xlsx") {
  const file = join(directory, `readback.${format}`);
  writeFileSync(file, bytes);
  expect(execFileSync("/usr/bin/unzip", ["-t", file], { encoding: "utf8" })).toContain(
    "No errors detected",
  );
  const archive = await JSZip.loadAsync(readFileSync(file), {
    checkCRC32: true,
  });
  for (const entry of Object.values(archive.files).filter((e) => !e.dir)) {
    const errors: string[] = [];
    new DOMParser({
      onError: (_level, message) => {
        errors.push(message);
      },
    }).parseFromString(await entry.async("string"), "application/xml");
    expect(errors, entry.name).toEqual([]);
  }
  expect(archive.file("[Content_Types].xml")).not.toBeNull();
  expect(archive.file("_rels/.rels")).not.toBeNull();
  return archive;
}
it.each(["docx", "xlsx"] as const)(
  "exports deterministic %s bytes and reads the real file back after SQLite reopen",
  async (format) => {
    const input = { id: "book", source: "book", format };
    expect(typeof service.export).toBe("function");
    const first = service.export(p, input);
    const second = service.export(p, input);
    expect(second.bytes).toEqual(first.bytes);
    expect(second.sha256).toBe(first.sha256);
    const archive = await unpack(first.bytes, format);
    if (format === "docx") {
      const doc = new DOMParser().parseFromString(
        await archive.file("word/document.xml")!.async("string"),
        "application/xml",
      );
      expect(doc.getElementsByTagNameNS(wordNS, "t").length).toBeGreaterThan(10);
      expect(doc.documentElement.textContent).toContain("北京 & <home>");
      expect(doc.getElementsByTagNameNS(wordNS, "tbl").length).toBe(1);
    } else {
      const doc = new DOMParser().parseFromString(
        await archive.file("xl/worksheets/sheet1.xml")!.async("string"),
        "application/xml",
      );
      const cells = Array.from(doc.getElementsByTagNameNS(sheetNS, "c"));
      expect(cells.find((c) => c.textContent === "00123")?.getAttribute("t")).toBe("inlineStr");
      expect(cells.find((c) => c.textContent === "=SUM(A1:A2)")?.getAttribute("t")).toBe(
        "inlineStr",
      );
      expect(cells.find((c) => c.textContent === "12.5")?.getAttribute("t")).toBe("n");
      expect(cells.find((c) => c.textContent === "9007199254740991")?.getAttribute("t")).toBe(
        "inlineStr",
      );
      expect(cells.some((c) => c.getAttribute("t") === "b" && c.textContent === "1")).toBe(true);
      expect(doc.getElementsByTagNameNS(sheetNS, "f").length).toBe(0);
    }
    db.close();
    db = openDaemonDatabase({
      path: join(directory, "state.db"),
      modules: personalDomainSchemas,
      logger: createTestLogger(),
    });
    service = new PersonalDomains(db, { now: () => at });
    expect(service.export(p, input).bytes).toEqual(first.bytes);
    expect(service.call(p, "export", input)).toMatchObject({
      sha256: first.sha256,
    });
  },
);
it("exports only authorized domain snapshots, validates scope and never includes health", () => {
  expect(typeof service.export).toBe("function");
  expect(() =>
    service.export(
      { ...p, ownerId: "bob", actorId: "bob" },
      { id: "book", source: "book", format: "xlsx" },
    ),
  ).toThrow("FORBIDDEN");
  expect(() =>
    service.export({ ...p, scope: "task" }, { id: "book", source: "book", format: "docx" }),
  ).toThrow("FORBIDDEN");
  expect(() => service.export(p, { id: "book", source: "health", format: "xlsx" })).toThrow(
    "INVALID_INPUT",
  );
});
it("exports full rule revision history on request", async () => {
  service.books.create(p, {
    id: "rules",
    expectedVersion: 0,
    title: "Rules",
    kind: "rulebook",
    selfWrite: false,
  });
  service.books.writeRule(p, {
    id: "r",
    expectedVersion: 0,
    bookId: "rules",
    text: "Old rule",
    roles: ["manager"],
    priority: 1,
    reviewAt: null,
    expiresAt: null,
  });
  service.books.updateRule(p, {
    id: "r",
    expectedVersion: 1,
    text: "New rule",
  });
  service.books.removeRule(p, { id: "r", expectedVersion: 2 });
  const archive = await unpack(
    service.export(p, {
      id: "rules",
      source: "book",
      format: "docx",
      history: true,
    }).bytes,
    "docx",
  );
  const doc = new DOMParser().parseFromString(
    await archive.file("word/document.xml")!.async("string"),
    "application/xml",
  );
  expect(doc.documentElement.textContent).toContain("Old rule");
  expect(doc.documentElement.textContent).toContain("New rule");
});
it.each(["direction", "tone", "page"] as const)(
  "exports an authorized %s and checks every relationship target",
  async (source) => {
    service.directions.create(p, {
      id: "direction",
      expectedVersion: 0,
      title: "Direction",
      parentId: null,
      managerId: null,
    });
    service.tones.create(p, {
      id: "tone",
      expectedVersion: 0,
      title: "Tone",
      instruction: "Precise",
      guardrails: ["Factual"],
      confirmed: true,
    });
    service.pages.create(p, {
      id: "page",
      expectedVersion: 0,
      title: "Page",
      scopeId: "home",
      elements: [{ key: "count", kind: "metric", label: "Count", value: 1 }],
      watch: null,
    });
    const input = {
      id: source,
      source,
      format: "xlsx",
      scopeId: source === "page" ? "home" : undefined,
    };
    const archive = await unpack(service.export(p, input).bytes, "xlsx");
    for (const entry of Object.values(archive.files).filter((e) => e.name.endsWith(".rels"))) {
      const doc = new DOMParser().parseFromString(await entry.async("string"), "application/xml");
      const base =
        entry.name === "_rels/.rels" ? "" : entry.name.slice(0, entry.name.indexOf("_rels/"));
      for (const link of Array.from(doc.getElementsByTagName("Relationship")))
        expect(archive.file(base + link.getAttribute("Target"))).not.toBeNull();
    }
    if (source === "page") {
      expect(() => service.export(p, { ...input, scopeId: "other" })).toThrow("FORBIDDEN");
      expect(() => service.export(p, { ...input, scopeId: undefined })).toThrow("INVALID_INPUT");
    }
  },
);
