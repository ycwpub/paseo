export interface NativeCreativeUi {
  copyImage?: (pngBase64: string) => Promise<void>;
  saveFile?: (file: { filename: string; mimeType: string; base64: string }) => Promise<void>;
}

export function utf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const output: string[] = [];
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index]!,
      b = bytes[index + 1] ?? 0,
      c = bytes[index + 2] ?? 0;
    output.push(
      alphabet[a >> 2]!,
      alphabet[((a & 3) << 4) | (b >> 4)]!,
      index + 1 < bytes.length ? alphabet[((b & 15) << 2) | (c >> 6)]! : "=",
      index + 2 < bytes.length ? alphabet[c & 63]! : "=",
    );
  }
  return output.join("");
}

export function nativeImageActions(host: NativeCreativeUi) {
  return {
    canCopy: typeof host.copyImage === "function",
    canSave: typeof host.saveFile === "function",
    async copy(pngBase64: string) {
      if (!host.copyImage) throw new Error("IMAGE_CLIPBOARD_UNAVAILABLE");
      await host.copyImage(pngBase64);
    },
    async save(file: { filename: string; mimeType: string; base64: string }) {
      if (!host.saveFile) throw new Error("IMAGE_DOWNLOAD_UNAVAILABLE");
      await host.saveFile(file);
    },
  };
}
