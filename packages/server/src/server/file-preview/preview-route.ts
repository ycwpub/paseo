import type { Express } from "express";
import type { DownloadTokenStore } from "../file-download/token-store.js";
import { DocumentPreviewError, LocalDocumentConverter } from "./local-document-converter.js";

export function mountFilePreview(
  app: Express,
  tokens: DownloadTokenStore,
  converter = new LocalDocumentConverter(),
): void {
  app.get("/api/files/preview", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const token = typeof req.query.token === "string" ? req.query.token.trim() : "";
    if (!token) {
      res.status(400).json({ code: "missing_token", error: "缺少预览令牌" });
      return;
    }
    const entry = tokens.consumeToken(token);
    if (!entry) {
      res.status(403).json({ code: "invalid_token", error: "预览令牌无效或已过期" });
      return;
    }
    const abort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) abort.abort();
    };
    res.on("close", onClose);
    void converter
      .preview({ absolutePath: entry.absolutePath, fileName: entry.fileName, signal: abort.signal })
      .then(
        (bytes) => {
          if (res.destroyed) return;
          res.setHeader("Content-Type", "application/pdf");
          res.setHeader(
            "Content-Disposition",
            `inline; filename*=UTF-8''${encodeURIComponent(entry.fileName.replace(/\.[^.]+$/, ".pdf"))}`,
          );
          return res.send(bytes);
        },
        (error: unknown) => {
          if (res.destroyed) return;
          const failure =
            error instanceof DocumentPreviewError
              ? error
              : new DocumentPreviewError("preview_failed", 500, "文档预览失败");
          res.status(failure.status).json({ code: failure.code, error: failure.message });
        },
      )
      .finally(() => res.off("close", onClose));
  });
}
