import { expect, it } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ServiceStore } from "./store.js";
import { DurableLogTransport } from "./transport.js";

it("resumes file-backed log capture after worker replacement and redacts split lines", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-transport-"));
  const store = new ServiceStore(home);
  await store.initialize("logs");
  try {
    const first = await DurableLogTransport.open(store, "logs");
    const files = await first.descriptors();
    await files.stdout.write("token=private");
    await first.drain();
    expect((await store.logs("logs")).logs).toBe("");
    await files.stdout.write("secret\nhello\n");
    await files.stdout.close();
    await files.stderr.close();
    const replacement = await DurableLogTransport.open(store, "logs");
    await replacement.drain();
    expect((await store.logs("logs")).logs).toContain("token=[REDACTED]");
    expect((await store.logs("logs")).logs).not.toContain("privatesecret");
    expect((await store.logs("logs")).logs).toContain("hello");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
it("never copy-truncates an active writer after a concurrent append", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-transport-live-"));
  const store = new ServiceStore(home);
  await store.initialize("logs");
  const transport = await DurableLogTransport.open(store, "logs");
  const files = await transport.descriptors();
  try {
    await files.stdout.write("x\n".repeat(6 * 1024 * 1024));
    const append = store.appendLog.bind(store);
    store.appendLog = async (id, stream, text) => {
      await append(id, stream, text);
      await files.stdout.write("concurrent-tail\n");
    };
    await transport.drain();
    expect(
      (await readFile(join(store.directory("logs"), "transport.stdout.log"), "utf8")).endsWith(
        "concurrent-tail\n",
      ),
    ).toBe(true);
  } finally {
    await files.stdout.close();
    await files.stderr.close();
    await rm(home, { recursive: true, force: true });
  }
});
