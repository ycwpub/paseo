import { describe, expect, it } from "vitest";
import pino from "pino";
import { createLarkSdkLogger } from "./lark-sdk-logger.js";

describe("Lark SDK logging isolation", () => {
  it("only logs numeric summaries, never SDK strings, payloads, headers or errors", () => {
    const lines: string[] = [];
    const logger = pino({ level: "trace" }, { write: (line) => lines.push(line) });
    const sdk = createLarkSdkLogger(logger);
    const unsafe = {
      code: 429,
      status: 503,
      msg: "private prompt",
      Authorization: "Bearer SECRET",
      config: { data: "question body", headers: { Authorization: "Bearer SECRET" } },
    };
    sdk.error("request failed Bearer SECRET", unsafe, new Error("private prompt"));
    sdk.debug("private prompt", unsafe);
    sdk.info("Bearer SECRET", unsafe);
    sdk.warn(unsafe);
    sdk.trace(unsafe);
    const output = lines.join("");
    expect(output).not.toContain("SECRET");
    expect(output).not.toContain("private prompt");
    expect(output).not.toContain("question body");
    expect(output).not.toContain("Authorization");
    expect(JSON.parse(lines[0]!)).toMatchObject({ code: 429, status: 503, msg: "Lark SDK event" });
  });
});
