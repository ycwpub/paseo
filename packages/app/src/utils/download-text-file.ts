import { isWeb } from "@/constants/platform";

export interface DownloadTextFileInput {
  fileName: string;
  content: string;
  mimeType: string;
}

function safeFileName(value: string): string {
  const normalized = value.trim().replace(/[\\/:*?"<>|]/gu, "-");
  return normalized || "download.txt";
}

export function triggerBrowserTextDownload(input: DownloadTextFileInput): void {
  if (typeof document === "undefined") throw new Error("当前环境不支持浏览器下载");
  const blob = new Blob([input.content], { type: input.mimeType });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = safeFileName(input.fileName);
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function downloadTextFile(input: DownloadTextFileInput): Promise<void> {
  if (isWeb) {
    triggerBrowserTextDownload(input);
    return;
  }
  const [{ File, Paths }, Sharing] = await Promise.all([
    import("expo-file-system"),
    import("expo-sharing"),
  ]);
  const directory = Paths.cache ?? Paths.document;
  if (!directory) throw new Error("没有可用的下载目录");
  const file = new File(directory, safeFileName(input.fileName));
  file.create({ overwrite: true, intermediates: true });
  file.write(input.content);
  if (!(await Sharing.isAvailableAsync())) {
    throw new Error("当前设备不支持分享下载文件");
  }
  await Sharing.shareAsync(file.uri, {
    mimeType: input.mimeType,
    dialogTitle: input.fileName,
  });
}
