import { afterEach, describe, expect, it, vi } from "vitest";
import {
  documentPreviewEndpoint,
  fetchDocumentPreview,
  isDocumentPreviewPath,
  DOCUMENT_PREVIEW_MAX_BYTES,
} from "./document-preview-model";
import { normalizeStoredHostProfile } from "@/types/host-connection";

afterEach(() => vi.unstubAllGlobals());
describe("document preview transport", () => {
  it("uses the existing direct Host endpoint and bearer credential, never external Office services", () => {
    const host = normalizeStoredHostProfile({
      serverId: "host",
      connections: [
        {
          type: "directTcp",
          endpoint: "localhost:6767",
          useTls: true,
          password: "secret",
        },
      ],
    });
    expect(documentPreviewEndpoint(host ?? undefined)).toEqual({
      url: "https://localhost:6767/api/files/preview",
      headers: { Authorization: "Bearer secret" },
    });
    expect(
      documentPreviewEndpoint(
        normalizeStoredHostProfile({
          serverId: "host",
          connections: [
            {
              type: "relay",
              relayEndpoint: "relay:443",
              daemonPublicKeyB64: "public-key",
            },
          ],
        }) ?? undefined
      )
    ).toBeNull();
    expect(isDocumentPreviewPath("PLAN.PPTX")).toBe(true);
    expect(isDocumentPreviewPath("plan.html")).toBe(false);
  });

  it("uses the profile credential for every direct connection", () => {
    const host = normalizeStoredHostProfile({
      serverId: "host",
      password: "profile-secret",
      connections: [{ type: "directTcp", endpoint: "localhost:6767" }],
    });
    expect(documentPreviewEndpoint(host ?? undefined)?.headers).toEqual({
      Authorization: "Bearer profile-secret",
    });
  });

  it("fetches an authorized PDF with no cache, cookies or redirects", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response("%PDF-1.4\nfixture", {
          headers: { "Content-Type": "application/pdf" },
        })
    );
    vi.stubGlobal("fetch", fetcher);
    const signal = new AbortController().signal;
    const blob = await fetchDocumentPreview({
      endpoint: {
        url: "http://localhost/api/files/preview",
        headers: { Authorization: "Bearer secret" },
      },
      token: "opaque capability",
      signal,
    });
    expect(await blob.text()).toContain("%PDF-");
    const [url, options] = fetcher.mock.calls[0] as unknown as [
      URL,
      RequestInit
    ];
    expect(url.searchParams.get("token")).toBe("opaque capability");
    expect(options).toMatchObject({
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal,
    });
  });

  it("reports converter unavailability and rejects non-PDF responses", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ error: "LibreOffice unavailable" }, { status: 503 })
    );
    const input = {
      endpoint: { url: "http://localhost/api/files/preview", headers: {} },
      token: "token",
      signal: new AbortController().signal,
    };
    await expect(fetchDocumentPreview(input)).rejects.toThrow(
      "LibreOffice unavailable"
    );
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response("<html>", { headers: { "Content-Type": "text/html" } })
    );
    await expect(fetchDocumentPreview(input)).rejects.toThrow("PDF");
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response("not PDF", {
          headers: { "Content-Type": "application/pdf" },
        })
    );
    await expect(fetchDocumentPreview(input)).rejects.toThrow("PDF");
  });

  it("cancels the stream when output exceeds the same server size ceiling", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(DOCUMENT_PREVIEW_MAX_BYTES + 1));
      },
      cancel,
    });
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(body, { headers: { "Content-Type": "application/pdf" } })
    );
    await expect(
      fetchDocumentPreview({
        endpoint: { url: "http://localhost/api/files/preview", headers: {} },
        token: "token",
        signal: new AbortController().signal,
      })
    ).rejects.toThrow("20 MB");
    expect(cancel).toHaveBeenCalledOnce();
  });
});
