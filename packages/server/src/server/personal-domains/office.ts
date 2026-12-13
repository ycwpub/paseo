import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import type { DomainExport } from "../../../../protocol/src/personal-domains.js";
import { fail } from "./core.js";

export type OfficeCell = string | number | boolean | null;
export interface OfficeSnapshot {
  title: string;
  header: string[];
  rows: OfficeCell[][];
}
const xmlHead = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const relationshipNS = "http://schemas.openxmlformats.org/package/2006/relationships";
const officeRelationshipNS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const sheetNS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const wordNS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function xml(value: string): string {
  for (const character of value) {
    const cp = character.codePointAt(0)!;
    if (
      (cp < 32 && cp !== 9 && cp !== 10 && cp !== 13) ||
      (cp >= 0xd800 && cp <= 0xdfff) ||
      cp === 0xfffe ||
      cp === 0xffff
    )
      fail("INVALID_INPUT", "Text contains invalid XML characters");
  }
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    .replace(/\r/g, "&#13;");
}
function relationships(items: Array<[string, string, string]>): string {
  return `${xmlHead}<Relationships xmlns="${relationshipNS}">${items
    .map(
      ([id, type, target]) =>
        `<Relationship Id="${id}" Type="${officeRelationshipNS}/${type}" Target="${xml(target)}"/>`,
    )
    .join("")}</Relationships>`;
}
function contentTypes(parts: Record<string, string>): string {
  return `${xmlHead}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${Object.entries(
    parts,
  )
    .map(([name, type]) => `<Override PartName="/${name}" ContentType="${type}"/>`)
    .join("")}</Types>`;
}

// Stored ZIP entries avoid compressor-version variability. Metadata is fixed at 1980-01-01.
function zip(parts: Record<string, string>): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const name of Object.keys(parts).sort()) {
    const filename = Buffer.from(name);
    const data = Buffer.from(parts[name]);
    const checksum = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt16LE(33, 12);
    header.writeUInt32LE(checksum, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(filename.length, 26);
    local.push(header, filename, data);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0x800, 8);
    record.writeUInt16LE(33, 14);
    record.writeUInt32LE(checksum, 16);
    record.writeUInt32LE(data.length, 20);
    record.writeUInt32LE(data.length, 24);
    record.writeUInt16LE(filename.length, 28);
    record.writeUInt32LE(offset, 42);
    central.push(record, filename);
    offset += header.length + filename.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
function paragraph(value: OfficeCell, bold = false): string {
  const runs = String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map(
      (line) =>
        `<w:r>${
          bold ? "<w:rPr><w:b/></w:rPr>" : ""
        }<w:t xml:space="preserve">${xml(line)}</w:t></w:r>`,
    )
    .join("<w:r><w:br/></w:r>");
  return `<w:p>${runs}</w:p>`;
}
function docx(snapshot: OfficeSnapshot): Record<string, string> {
  const rows = [snapshot.header, ...snapshot.rows]
    .map(
      (row, index) =>
        `<w:tr>${row
          .map(
            (cell) =>
              `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/>${
                index === 0 ? '<w:shd w:fill="E8EDF4"/>' : ""
              }</w:tcPr>${paragraph(cell, index === 0)}</w:tc>`,
          )
          .join("")}</w:tr>`,
    )
    .join("");
  return {
    "[Content_Types].xml": contentTypes({
      "word/document.xml":
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
      "word/styles.xml":
        "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml",
    }),
    "_rels/.rels": relationships([["rId1", "officeDocument", "word/document.xml"]]),
    "word/_rels/document.xml.rels": relationships([["rId1", "styles", "styles.xml"]]),
    "word/styles.xml": `${xmlHead}<w:styles xmlns:w="${wordNS}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="PingFang SC"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
    "word/document.xml": `${xmlHead}<w:document xmlns:w="${wordNS}"><w:body>${paragraph(
      snapshot.title,
      true,
    )}<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders><w:top w:val="single" w:sz="4" w:color="D9DEE7"/><w:bottom w:val="single" w:sz="4" w:color="D9DEE7"/><w:insideH w:val="single" w:sz="4" w:color="D9DEE7"/></w:tblBorders></w:tblPr><w:tblGrid>${snapshot.header
      .map(() => '<w:gridCol w:w="1500"/>')
      .join(
        "",
      )}</w:tblGrid>${rows}</w:tbl><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`,
  };
}
function column(index: number): string {
  let out = "";
  for (let n = index + 1; n; n = Math.floor((n - 1) / 26))
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  return out;
}
function xlsx(snapshot: OfficeSnapshot): Record<string, string> {
  const rows = [snapshot.header, ...snapshot.rows]
    .map(
      (row, index) =>
        `<row r="${index + 1}">${row
          .map((value, col) => {
            const dataStyle = index % 2 === 0 ? 2 : 0;
            const style = index === 0 ? 1 : dataStyle;
            const attributes = `r="${column(col)}${index + 1}" s="${style}"`;
            if (typeof value === "number") {
              if (!Number.isFinite(value)) fail("INVALID_INPUT");
              const significantDigits = String(value)
                .split(/[eE]/)[0]
                .replace(/[^0-9]/g, "")
                .replace(/^0+|0+$/g, "").length;
              if (significantDigits <= 15) return `<c ${attributes} t="n"><v>${value}</v></c>`;
              value = String(value);
            }
            if (typeof value === "boolean") return `<c ${attributes} t="b"><v>${+value}</v></c>`;
            const text = value ?? "";
            if (text.length > 32767) fail("INVALID_INPUT", "Excel cell is too long");
            // All strings stay literal, including leading zeros and =/@/+/- prefixes.
            return `<c ${attributes} t="inlineStr"><is><t xml:space="preserve">${xml(
              text,
            )}</t></is></c>`;
          })
          .join("")}</row>`,
    )
    .join("");
  return {
    "[Content_Types].xml": contentTypes({
      "xl/workbook.xml":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
      "xl/worksheets/sheet1.xml":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
      "xl/styles.xml": "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml",
    }),
    "_rels/.rels": relationships([["rId1", "officeDocument", "xl/workbook.xml"]]),
    "xl/workbook.xml": `${xmlHead}<workbook xmlns="${sheetNS}" xmlns:r="${officeRelationshipNS}"><sheets><sheet name="Domains" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": relationships([
      ["rId1", "worksheet", "worksheets/sheet1.xml"],
      ["rId2", "styles", "styles.xml"],
    ]),
    "xl/worksheets/sheet1.xml": `${xmlHead}<worksheet xmlns="${sheetNS}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="${
      snapshot.header.length
    }" width="24" customWidth="1"/></cols><sheetData>${rows}</sheetData><autoFilter ref="A1:${column(
      snapshot.header.length - 1,
    )}${snapshot.rows.length + 1}"/></worksheet>`,
    "xl/styles.xml": `${xmlHead}<styleSheet xmlns="${sheetNS}"><fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EDF4"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF7F9FC"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom style="thin"><color rgb="FFD9DEE7"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="0" fillId="3" borderId="0" xfId="0" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
  };
}
export function exportOffice(
  snapshot: OfficeSnapshot,
  format: "docx" | "xlsx",
  source: string,
): DomainExport {
  if (
    snapshot.header.length < 1 ||
    snapshot.header.length > 50 ||
    snapshot.rows.length > 10000 ||
    snapshot.rows.some((row) => row.length !== snapshot.header.length)
  )
    fail("INVALID_INPUT", "Invalid or oversized export table");
  const bytes = zip(format === "docx" ? docx(snapshot) : xlsx(snapshot));
  if (bytes.length > 16 * 1024 * 1024) fail("INVALID_INPUT", "Export exceeds 16 MiB");
  return {
    filename: `${source}.${format}`,
    mimeType:
      format === "docx"
        ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}
