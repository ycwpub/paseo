import { expect, it } from "vitest";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { servePersonaProgram } from "./sdk/program.js";

it("program SDK brokers typed host calls and request-scoped cancellation with original frames", async () => {
  const input = new PassThrough(),
    output = new PassThrough();
  const frames: Array<Record<string, unknown>> = [];
  const reader = createInterface({ input: output });
  reader.on("line", (line) => {
    const frame = JSON.parse(line);
    frames.push(frame);
    if (frame.method === "host.call")
      input.write(JSON.stringify({ id: frame.id, result: { value: "secret" } }) + "\n");
  });
  let aborted = false;
  const program = servePersonaProgram(
    {
      id: "example",
      version: "1.0.0",
      manifest: {},
      namespaces: {
        secrets: async (_method, _params, context) =>
          context.call("host.call", {
            contribution: "secret_providers:secret",
            method: "secrets.resolve",
            params: { reference: "ref" },
          }),
        ui: async (_method, _params, context) => {
          await new Promise<void>((resolve) => {
            context.signal.addEventListener(
              "abort",
              () => {
                aborted = true;
                resolve();
              },
              { once: true },
            );
          });
          return {};
        },
      },
    },
    input,
    output,
  );
  const until = async (test: () => boolean) => {
    for (let i = 0; i < 100 && !test(); i++) await new Promise((r) => setTimeout(r, 5));
    expect(test()).toBe(true);
  };
  try {
    input.write('{"id":"1","method":"initialize","params":{"protocol":1}}\n');
    await until(() => frames.some((f) => f.id === "1"));
    input.write('{"id":"2","method":"secrets.resolve","params":{}}\n');
    await until(() => frames.some((f) => f.id === "2"));
    expect(frames.find((f) => f.id === "2")?.result).toEqual({ value: "secret" });
    input.write('{"id":"3","method":"ui.wait","params":{}}\n');
    await new Promise((r) => setTimeout(r, 10));
    input.write('{"event":"rpc.cancel","params":{"id":"3"}}\n');
    await until(() => aborted);
  } finally {
    await program.close();
    reader.close();
    input.destroy();
    output.destroy();
  }
});
