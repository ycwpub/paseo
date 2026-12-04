import { describe, expect, it, vi } from "vitest";
import type { HttpInstance } from "@larksuiteoapi/node-sdk";
import { createLarkSdkHttp } from "./lark-sdk-http.js";

describe("Lark isolated SDK HTTP boundary", () => {
  it("keeps a token acquisition DNS failure diagnosable without retrying POST", async () => {
    const request = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("private credentials"), { code: "ENOTFOUND" }));
    const http = createLarkSdkHttp({ request });
    await expect(http.post("/auth/token", { app_secret: "SECRET" })).rejects.toMatchObject({
      transportCode: "ENOTFOUND",
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("removes Axios payload/config from errors before generated SDK helpers can log or propagate them", async () => {
    const unsafe = Object.assign(new Error("Authorization Bearer SECRET private prompt"), {
      config: { data: "private prompt", headers: { Authorization: "Bearer SECRET" } },
      response: { data: { code: 123, msg: "private prompt" } },
    });
    const request = vi.fn().mockRejectedValue(unsafe);
    const http = createLarkSdkHttp({ request } as unknown as HttpInstance);
    let failure: unknown;
    try {
      await http.post("/test", { private: "payload" });
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({ code: 123 });
    expect(JSON.stringify(failure)).not.toContain("SECRET");
    expect(JSON.stringify(failure)).not.toContain("payload");
    expect(String(failure)).not.toContain("private prompt");
    expect(request).toHaveBeenCalledExactlyOnceWith({
      url: "/test",
      method: "POST",
      data: { private: "payload" },
    });
  });
});
