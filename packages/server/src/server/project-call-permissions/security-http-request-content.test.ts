import { describe, expect, it, vi } from "vitest";
import { captureSecurityHttpRequestContent } from "./security-http-request-content.js";

describe("captureSecurityHttpRequestContent", () => {
  it("omits complete and unterminated multiline private-key PEM bodies and embedded values", async () => {
    for (const pem of [
      'private_key="-----BEGIN PRIVATE KEY-----\nprivate-pem-material\n-----END PRIVATE KEY-----"',
      "-----BEGIN RSA PRIVATE KEY-----\nprivate-pem-material",
      "-----BEGIN ENCRYPTED PRIVATE KEY\nprivate-pem-material",
    ]) {
      expect(
        await captureSecurityHttpRequestContent({
          url: "http://example.com/",
          body: pem,
          headers: { "content-type": "text/plain" },
        }),
      ).toMatchObject({
        body: null,
        bodyStatus: "unavailable",
        bodyBytes: Buffer.byteLength(pem),
        redacted: true,
      });
      const url = new URL("http://example.com/");
      url.searchParams.set("note", pem);
      const content = await captureSecurityHttpRequestContent({ url });
      expect(content.query).not.toContain("private-pem-material");
      expect(content.redacted).toBe(true);
    }
  });

  it("scans large adversarial text without overlapping key retries and preserves ordinary text", async () => {
    const adversarial = "a-".repeat(500_000);
    const normal = await captureSecurityHttpRequestContent({
      url: "http://example.com/",
      body: adversarial,
    });
    expect(normal).toMatchObject({
      body: adversarial.slice(0, 16_384),
      bodyBytes: 1_000_000,
      bodyStatus: "captured",
      truncated: true,
      redacted: false,
    });
    const credentials = await captureSecurityHttpRequestContent({
      url: "http://example.com/",
      body: `${adversarial}\r\nsecret_key=live-secret trailing text\r\nhello`,
    });
    expect(credentials).toMatchObject({
      body: adversarial.slice(0, 16_384),
      bodyStatus: "captured",
      truncated: true,
      redacted: true,
    });
    expect(
      await captureSecurityHttpRequestContent({
        url: "http://example.com/",
        body: "normal: unchanged\r\nsecretKey: live-secret\r\nhello",
      }),
    ).toMatchObject({
      body: "normal: unchanged\r\nsecretKey: [REDACTED]\r\nhello",
      redacted: true,
    });
  });

  it("redacts secret and private key variants in JSON, query and form fields", async () => {
    const fields = ["secret_key", "secretKey", "private_key", "privateKey", "signingKey"];
    const form = new URLSearchParams(fields.map((field) => [field, "live-secret"]));
    const query = await captureSecurityHttpRequestContent({ url: `http://example.com/?${form}` });
    expect(query.query).not.toContain("live-secret");
    for (const [body, contentType] of [
      [JSON.stringify(Object.fromEntries(form)), "application/json"],
      [form.toString(), "application/x-www-form-urlencoded"],
    ]) {
      const content = await captureSecurityHttpRequestContent({
        url: "http://example.com/",
        body,
        headers: { "content-type": contentType },
      });
      expect(content.body).not.toContain("live-secret");
      expect(content.bodyStatus).toBe("captured");
      expect(content.redacted).toBe(true);
    }
  });

  it("bounds managed capture input before copying and skips binary or encoded Blob reads", async () => {
    const oversized = new Blob([new Uint8Array(16 * 1024 * 1024 + 1)], {
      type: "application/json",
    });
    const read = vi.spyOn(oversized, "arrayBuffer");
    expect(
      await captureSecurityHttpRequestContent({ url: "http://example.com/", body: oversized }),
    ).toMatchObject({
      body: null,
      bodyBytes: oversized.size,
      bodyStatus: "unavailable",
      truncated: true,
    });
    expect(read).not.toHaveBeenCalled();
    const string = "x".repeat(16 * 1024 * 1024 + 1);
    expect(
      await captureSecurityHttpRequestContent({ url: "http://example.com/", body: string }),
    ).toMatchObject({
      body: null,
      bodyBytes: Buffer.byteLength(string),
      bodyStatus: "unavailable",
      truncated: true,
    });
    for (const [type, headers, status] of [
      ["application/octet-stream", {}, "binary"],
      ["text/plain", { "content-encoding": "gzip" }, "encoded"],
    ] as const) {
      const blob = new Blob(["private-content"], { type });
      const blobRead = vi.spyOn(blob, "arrayBuffer");
      expect(
        await captureSecurityHttpRequestContent({
          url: "http://example.com/",
          body: blob,
          headers,
        }),
      ).toMatchObject({ body: null, bodyBytes: blob.size, bodyStatus: status });
      expect(blobRead).not.toHaveBeenCalled();
    }
  });

  it("normalizes camelCase and separator variants of credential field names", async () => {
    const fields = [
      "accessToken",
      "refresh_token",
      "clientSecret",
      "userPassword",
      "apiKey",
      "API-KEY",
      "Authorization",
      "Cookie",
    ];
    const url = new URL("http://example.com/");
    for (const field of fields) url.searchParams.set(field, "private-value");
    const content = await captureSecurityHttpRequestContent({
      url,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(Object.fromEntries(fields.map((field) => [field, "private-value"]))),
    });
    expect(content.bodyStatus).toBe("captured");
    expect(content.query).not.toContain("private-value");
    expect(content.body).not.toContain("private-value");
    expect(content.redacted).toBe(true);
  });

  it("bounds and redacts content type and keeps query redaction flags for noncaptured bodies", async () => {
    const contentType = `application/${"x".repeat(400)}`;
    expect(
      await captureSecurityHttpRequestContent({
        url: "http://example.com/",
        body: "binary",
        headers: { "content-type": contentType },
      }),
    ).toMatchObject({
      contentType: contentType.slice(0, 256),
      truncated: true,
      bodyStatus: "binary",
    });
    expect(
      await captureSecurityHttpRequestContent({
        url: "http://example.com/",
        headers: { "content-type": "text/plain; token=private-value" },
      }),
    ).toMatchObject({ contentType: "text/plain", bodyStatus: "empty", redacted: true });
    for (const [body, headers, bodyStatus] of [
      [null, {}, "empty"],
      [new Uint8Array([0, 255]), { "content-type": "application/octet-stream" }, "binary"],
      ["compressed", { "content-type": "text/plain", "content-encoding": "gzip" }, "encoded"],
      [new ReadableStream(), {}, "unavailable"],
    ] as const) {
      expect(
        await captureSecurityHttpRequestContent({
          url: "http://example.com/?accessToken=private-value",
          body,
          headers,
        }),
      ).toMatchObject({
        body: null,
        bodyStatus,
        query: "accessToken=%5BREDACTED%5D",
        redacted: true,
      });
    }
  });

  it("captures query and JSON with recursive credential redaction without modifying bytes", async () => {
    const body = Buffer.from(
      '{"name":"item","nested":{"password":"private-pass"},"token":["private-token"],"note":"Bearer private-bearer"}',
    );
    const before = Buffer.from(body);
    const content = await captureSecurityHttpRequestContent({
      url: "https://user:pass@example.com/items?page=2&%61pi_key=private-key&note=Basic+YWJj#private-hash",
      body,
      headers: {
        "content-type": "application/json; charset=utf-8",
        authorization: "private-header",
      },
    });
    expect(content).toEqual({
      query: "page=2&api_key=%5BREDACTED%5D&note=Basic+%5BREDACTED%5D",
      body: '{"name":"item","nested":{"password":"[REDACTED]"},"token":"[REDACTED]","note":"Bearer [REDACTED]"}',
      contentType: "application/json",
      bodyBytes: body.length,
      bodyStatus: "captured",
      truncated: false,
      redacted: true,
    });
    expect(body).toEqual(before);
  });

  it("redacts credential assignments and embedded JSON in decoded query values and JSON strings", async () => {
    const url = new URL("http://example.com/");
    url.searchParams.set("payload", '{"password":"private-pass"}');
    url.searchParams.set("broken", '{"to\\u006ben":"private-token",oops');
    url.searchParams.set("note", "secret=private-secret");
    const content = await captureSecurityHttpRequestContent({
      url,
      body: '{"note":"authorization: Basic YWJj"}',
      headers: { "content-type": "application/json" },
    });
    expect(content.query).not.toMatch(/private-|YWJj/u);
    expect(content.body).not.toContain("YWJj");
    expect(content.bodyStatus).toBe("captured");
    expect(content.redacted).toBe(true);
  });

  it("captures immutable text blobs and marks FormData binary without reading a stream", async () => {
    const blob = new Blob(['{"name":"item","token":"private-token"}'], {
      type: "application/json",
    });
    expect(
      await captureSecurityHttpRequestContent({ url: "http://example.com/", body: blob }),
    ).toMatchObject({
      body: '{"name":"item","token":"[REDACTED]"}',
      contentType: "application/json",
      bodyBytes: blob.size,
      bodyStatus: "captured",
      redacted: true,
    });
    expect(await blob.text()).toBe('{"name":"item","token":"private-token"}');
    const form = new FormData();
    form.set("password", "private-pass");
    expect(
      await captureSecurityHttpRequestContent({ url: "http://example.com/", body: form }),
    ).toMatchObject({
      body: null,
      contentType: "multipart/form-data",
      bodyBytes: null,
      bodyStatus: "binary",
    });
    expect(
      await captureSecurityHttpRequestContent({
        url: "http://example.com/",
        body: "private-body",
        headers: { "content-type": "invalid Bearer private-header" },
      }),
    ).toMatchObject({ body: null, contentType: null, bodyStatus: "binary" });
  });

  it("captures text and urlencoded bodies, redacting known fields and authentication patterns", async () => {
    const content = await captureSecurityHttpRequestContent({
      url: "http://example.com/",
      headers: { "content-type": "text/plain" },
      body: 'password: "private-pass"\ntoken=private-token secret: private-secret\nauthorization: Bearer private-auth\ncookie: session=private-cookie\napi_key=private-key\nnote: Basic YWJj\nhello world',
    });
    expect(content.bodyStatus).toBe("captured");
    expect(content.body).toContain("hello world");
    expect(content.body).not.toMatch(/private-|YWJj/u);
    expect(content.redacted).toBe(true);
    const form = new URLSearchParams("name=item&password=private-pass&note=Bearer+private-auth");
    const before = form.toString();
    expect(
      await captureSecurityHttpRequestContent({ url: "http://example.com/", body: form }),
    ).toMatchObject({
      body: "name=item&password=%5BREDACTED%5D&note=Bearer+%5BREDACTED%5D",
      contentType: "application/x-www-form-urlencoded",
      bodyBytes: Buffer.byteLength(before),
      bodyStatus: "captured",
      redacted: true,
    });
    expect(form.toString()).toBe(before);
  });

  it("redacts before truncation and bounds multibyte query and body previews by UTF8 bytes", async () => {
    const content = await captureSecurityHttpRequestContent({
      url: `http://example.com/?token=${"private".repeat(3000)}&q=${"x".repeat(20_000)}`,
      headers: { "content-type": "text/plain" },
      body: `password=${"private".repeat(3000)}\n${"\u4e2d".repeat(6000)}`,
    });
    expect(content.bodyStatus).toBe("captured");
    expect(content.redacted).toBe(true);
    expect(content.truncated).toBe(true);
    expect(content.query).toContain("token=%5BREDACTED%5D&q=");
    expect(content.body).toContain("[REDACTED]");
    expect(content.body).not.toContain("private");
    expect(Buffer.byteLength(content.query)).toBeLessThanOrEqual(16_384);
    expect(Buffer.byteLength(content.body!)).toBeLessThanOrEqual(16_384);
    expect(content.body).not.toContain("\ufffd");
  });

  it("omits malformed JSON, binary, multipart and encoded bodies, and leaves streams unlocked", async () => {
    for (const body of [
      '{"password":"private',
      '{"to\\u006ben": "private",',
      '{"secret":{"nested":"private"},oops',
    ]) {
      expect(
        await captureSecurityHttpRequestContent({
          url: "http://example.com/",
          body,
          headers: { "content-type": "application/json" },
        }),
      ).toMatchObject({ body: null, bodyStatus: "unavailable", redacted: true });
    }
    for (const [body, headers, bodyStatus] of [
      [new Uint8Array([0, 255, 1]), { "content-type": "text/plain" }, "binary"],
      ["private-binary", { "content-type": "application/octet-stream" }, "binary"],
      [
        "private-multipart",
        { "content-type": "multipart/form-data; boundary=private-boundary" },
        "binary",
      ],
      [
        "private-encoded",
        { "content-type": "application/json", "content-encoding": "gzip" },
        "encoded",
      ],
      ["private-charset", { "content-type": "text/plain; charset=iso-8859-1" }, "encoded"],
    ] as const) {
      expect(
        await captureSecurityHttpRequestContent({ url: "http://example.com/", body, headers }),
      ).toMatchObject({ body: null, bodyStatus, bodyBytes: Buffer.byteLength(body) });
    }
    const stream = new ReadableStream();
    expect(
      await captureSecurityHttpRequestContent({ url: "http://example.com/", body: stream }),
    ).toMatchObject({ body: null, bodyBytes: null, bodyStatus: "unavailable" });
    expect(stream.locked).toBe(false);
    expect(
      await captureSecurityHttpRequestContent({ url: "https://example.com/", encrypted: true }),
    ).toEqual({
      query: "",
      body: null,
      contentType: null,
      bodyBytes: null,
      bodyStatus: "encrypted",
      truncated: false,
      redacted: false,
    });
    expect(await captureSecurityHttpRequestContent({ url: "http://example.com/" })).toMatchObject({
      body: null,
      bodyBytes: 0,
      bodyStatus: "empty",
    });
  });
});
