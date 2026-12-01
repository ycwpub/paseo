import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdir, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { findExecutable } from "../../executable-resolution/executable-resolution.js";

export const DOCUMENT_PREVIEW_MAX_BYTES = 20 * 1024 * 1024;
const OFFICE_EXTENSIONS = new Set([
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
  ".odt",
  ".ods",
  ".odp",
  ".rtf",
]);
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

export class DocumentPreviewError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function readBoundedDocument(filePath: string, signal: AbortSignal): Promise<Buffer> {
  const handle = await open(filePath, OPEN_FLAGS);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new DocumentPreviewError("not_found", 404, "文件不存在");
    if (stat.size > DOCUMENT_PREVIEW_MAX_BYTES)
      throw new DocumentPreviewError("too_large", 413, "预览文件超过 20 MB");
    // Read through the authorized descriptor, with a hard cap even if the file grows.
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > stat.size)
      throw new DocumentPreviewError("file_changed", 409, "文件已变化，请重新预览");
    return bytes.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

export async function discoverLibreOffice(): Promise<string | null> {
  const candidates = [
    process.env.PASEO_LIBREOFFICE_PATH,
    "/Applications/LibreOffice.app/Contents/MacOS/soffice",
    await findExecutable("libreoffice"),
    await findExecutable("soffice"),
  ];
  for (const candidate of candidates) {
    if (!candidate || !path.isAbsolute(candidate)) continue;
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Try the next local installation.
    }
  }
  return null;
}

interface ConversionInput {
  executable: string;
  directory: string;
  inputPath: string;
  signal: AbortSignal;
}
interface ConverterOptions {
  discover?: () => Promise<string | null>;
  run?: (input: ConversionInput) => Promise<void>;
  timeoutMs?: number;
}

async function runLibreOffice(input: ConversionInput): Promise<void> {
  const profile = path.join(input.directory, "profile");
  await mkdir(profile);
  await writeFile(
    path.join(profile, "registrymodifications.xcu"),
    `<?xml version="1.0"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop><prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item>
</oor:items>`,
  );
  await new Promise<void>((resolve, reject) => {
    execFile(
      input.executable,
      [
        `-env:UserInstallation=${pathToFileURL(profile).href}`,
        "--headless",
        "--nologo",
        "--nodefault",
        "--norestore",
        "--nofirststartwizard",
        "--convert-to",
        "pdf",
        "--outdir",
        input.directory,
        input.inputPath,
      ],
      {
        cwd: input.directory,
        signal: input.signal,
        killSignal: "SIGKILL",
        maxBuffer: 64 * 1024,
        timeout: 30_000,
        windowsHide: true,
      },
      (error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      },
    );
  });
}

export class LocalDocumentConverter {
  private active = 0;
  private readonly discover: () => Promise<string | null>;
  private readonly run: (input: ConversionInput) => Promise<void>;
  private readonly timeoutMs: number;

  constructor(options: ConverterOptions = {}) {
    this.discover = options.discover ?? discoverLibreOffice;
    this.run = options.run ?? runLibreOffice;
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  async preview(input: {
    absolutePath: string;
    fileName: string;
    signal: AbortSignal;
  }): Promise<Buffer> {
    const extension = path.extname(input.fileName).toLowerCase();
    if (extension !== ".pdf" && !OFFICE_EXTENSIONS.has(extension)) {
      throw new DocumentPreviewError("unsupported", 415, "此文件类型不支持文档预览");
    }
    if (this.active >= 2) throw new DocumentPreviewError("busy", 429, "预览转换繁忙，请稍后重试");
    this.active++;
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(this.timeoutMs)]);
    let directory: string | undefined;
    try {
      const bytes = await readBoundedDocument(input.absolutePath, signal);
      if (extension === ".pdf") return validatePdf(bytes);
      const executable = await this.discover();
      signal.throwIfAborted();
      if (!executable)
        throw new DocumentPreviewError(
          "converter_unavailable",
          503,
          "Host 未安装 LibreOffice，无法在本地预览 Office 文件",
        );
      directory = await mkdtemp(path.join(tmpdir(), "paseo-document-preview-"));
      const inputPath = path.join(directory, `document${extension}`);
      await writeFile(inputPath, bytes, { mode: 0o600 });
      await this.run({ executable, directory, inputPath, signal });
      signal.throwIfAborted();
      return validatePdf(await readBoundedDocument(path.join(directory, "document.pdf"), signal));
    } catch (error) {
      if (error instanceof DocumentPreviewError) throw error;
      if (signal.aborted)
        throw new DocumentPreviewError("conversion_timeout", 408, "预览已取消或转换超时");
      if (directory)
        throw new DocumentPreviewError(
          "conversion_failed",
          422,
          "本地转换失败，文件可能损坏或已加密",
        );
      throw new DocumentPreviewError("not_found", 404, "文件不存在或无法读取");
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true });
      this.active--;
    }
  }
}

function validatePdf(bytes: Buffer): Buffer {
  if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
    throw new DocumentPreviewError("unsupported", 415, "文件不是有效的 PDF");
  }
  return bytes;
}
