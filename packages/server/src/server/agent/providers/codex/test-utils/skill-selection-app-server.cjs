const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const home = process.env.CODEX_HOME || path.join(process.env.HOME, ".codex");
const transcript = process.env.S1_TRANSCRIPT;
const record = (event) => fs.appendFileSync(transcript, JSON.stringify(event) + "\n");
record({ type: "spawn", pid: process.pid, argv: process.argv.slice(2), home });
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  record({ type: "request", message });
  if (message.id === undefined) return;
  let result = {};
  if (message.method === "initialize") result = { codexHome: home };
  if (message.method === "model/list")
    result = { data: [{ id: "fixture-model", isDefault: true }] };
  // This transport fixture declares no private native rules, not native TOML acceptance.
  if (message.method === "config/read") result = { config: {}, origins: {}, layers: [] };
  if (message.method === "collaborationMode/list" || message.method === "thread/loaded/list") {
    result = { data: [] };
  }
  if (message.method === "thread/start")
    result = { thread: { id: `fixture-thread-${process.pid}` } };
  if (message.method === "thread/read") result = { thread: { turns: [] } };
  // Only transport: discovery must exercise the production filesystem fallback.
  const response =
    message.method === "skills/list"
      ? { id: message.id, error: { code: -32601, message: "force production filesystem fallback" } }
      : { id: message.id, result };
  process.stdout.write(JSON.stringify(response) + "\n");
});
