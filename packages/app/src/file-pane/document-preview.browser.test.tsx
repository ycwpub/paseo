import React from "react";
import { render, cleanup, screen } from "@testing-library/react";
import { page } from "vitest/browser";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { DocumentPreview } from "./document-preview";
import { normalizeStoredHostProfile } from "@/types/host-connection";

const mocked = vi.hoisted(() => {
  const token = vi.fn(async () => ({ token: "local-capability" }));
  return { token, client: { requestDownloadToken: token }, hosts: [] as unknown[] };
});
vi.mock("@/runtime/host-runtime", () => ({ useHosts: () => mocked.hosts }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (state: unknown) => unknown) =>
    select({ sessions: { host: { client: mocked.client } } }),
}));
beforeEach(() => {
  mocked.hosts = [
    normalizeStoredHostProfile({
      serverId: "host",
      connections: [{ type: "directTcp", endpoint: "localhost:6767" }],
    }),
  ];
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function localPdf(): string {
  const content = "BT /F1 24 Tf 60 700 Td (Paseo local PDF viewer evidence) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((value, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${value}\nendobj\n`;
  });
  const start = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((value) => `${String(value).padStart(10, "0")} 00000 n \n`)
    .join("")}`;
  return `${pdf}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
}
const harnessStyle = { position: "relative", width: 1000, height: 800 } as const;

it("offers an authorized local download instead of an iframe when PDF viewing is disabled", async () => {
  vi.spyOn(navigator, "pdfViewerEnabled", "get").mockReturnValue(false);
  const pdf = localPdf();
  const nativeFetch = fetch;
  const fetcher = vi.fn(
    async () => new Response(pdf, { headers: { "Content-Type": "application/pdf" } }),
  );
  vi.stubGlobal("fetch", fetcher);
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const result = render(
    <DocumentPreview
      serverId="host"
      workspaceRoot="/workspace"
      path="/workspace/report.docx"
      active
    />,
  );
  await expect.element(page.getByRole("alert")).toHaveTextContent("浏览器不支持内嵌 PDF");
  expect(screen.queryByTestId("document-pdf-viewer")).toBeNull();
  const download = screen.getByRole("link", { name: "下载 PDF，使用本地阅读器打开" });
  const url = download.getAttribute("href")!;
  expect(url).toMatch(/^blob:/);
  expect(download.getAttribute("download")).toBe("report.pdf");
  expect(await (await nativeFetch(url)).text()).toBe(pdf);
  expect(mocked.token).toHaveBeenCalledWith("/workspace", "/workspace/report.docx");
  expect(fetcher).toHaveBeenCalledOnce();
  result.unmount();
  expect(revoke).toHaveBeenCalledWith(url);
});

async function hasPaintedPdfText(): Promise<boolean> {
  const shot = await page.screenshot({ base64: true, save: false });
  const image = new Image();
  image.src = `data:image/png;base64,${shot}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = 600;
  canvas.height = 150;
  const context = canvas.getContext("2d")!;
  const scale = image.naturalWidth / 1280;
  // Inside the fixture's white PDF page, excluding the browser toolbar and sidebar.
  context.drawImage(image, 350 * scale, 130 * scale, 600 * scale, 150 * scale, 0, 0, 600, 150);
  const pixels = context.getImageData(0, 0, 600, 150).data;
  let dark = 0;
  let white = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    if (pixels[index] < 80 && pixels[index + 1] < 80 && pixels[index + 2] < 80) dark++;
    if (pixels[index] > 240 && pixels[index + 1] > 240 && pixels[index + 2] > 240) white++;
  }
  return dark > 500 && white > 75_000;
}

it.skipIf(!navigator.pdfViewerEnabled)(
  "opens actual local PDF bytes in Chromium's embedded viewer and revokes them on close",
  async () => {
    await page.viewport(1280, 900);
    const pdf = localPdf();
    const nativeFetch = fetch;
    const fetcher = vi.fn(
      async () => new Response(pdf, { headers: { "Content-Type": "application/pdf" } }),
    );
    vi.stubGlobal("fetch", fetcher);
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const result = render(
      <div style={harnessStyle}>
        <DocumentPreview
          serverId="host"
          workspaceRoot="/workspace"
          path="/workspace/report.pdf"
          active
        />
      </div>,
    );
    await expect.element(page.getByTestId("document-pdf-viewer")).toBeVisible();
    const frame = screen.getByTestId("document-pdf-viewer") as HTMLIFrameElement;
    expect(frame.src).toMatch(/^blob:/);
    expect(await (await nativeFetch(frame.src)).text()).toBe(pdf);
    await expect.poll(hasPaintedPdfText, { timeout: 8000 }).toBe(true);
    // The embedded PDF UI is browser-owned, so capture the actual compositor surface.
    await page.screenshot({
      path: "/tmp/paseo-preview-evidence-20261201/local-document-pdf-viewer.png",
    });
    const url = frame.src;
    result.unmount();
    expect(revoke).toHaveBeenCalledWith(url);
  },
);
