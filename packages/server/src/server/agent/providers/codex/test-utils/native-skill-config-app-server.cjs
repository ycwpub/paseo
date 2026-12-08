const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const home = process.env.R3_ACTUAL_HOME;
const record = (event) =>
  fs.appendFileSync(process.env.R3_TRANSCRIPT, JSON.stringify(event) + "\n");
record({ type: "spawn", pid: process.pid, home });
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  record({ type: "request", message });
  if (message.id === undefined) return;
  let result = {};
  if (message.method === "initialize") result = { codexHome: home };
  if (message.method === "model/list")
    result = { data: [{ id: "fixture", isDefault: true, defaultReasoningEffort: "medium" }] };
  if (message.method === "config/read") {
    if (process.env.R3_CONFIG_ERROR === "1") {
      process.stdout.write(
        JSON.stringify({
          id: message.id,
          error: { code: -32000, message: "native config unavailable" },
        }) + "\n",
      );
      return;
    }
    // Structured native config/read protocol fixture, not a TOML parser or native acceptance proof.
    const config = JSON.parse(fs.readFileSync(path.join(home, "resolved-config.json"), "utf8"));
    result = {
      config,
      layers: fs.existsSync(path.join(home, "config-layers.json"))
        ? JSON.parse(fs.readFileSync(path.join(home, "config-layers.json"), "utf8"))
        : [
            {
              name: { type: "user", file: path.join(home, "config.toml"), profile: null },
              config,
              disabledReason: null,
            },
          ],
    };
  }
  if (message.method === "thread/start") result = { thread: { id: `r3-${process.pid}` } };
  if (message.method === "thread/read") result = { thread: { turns: [] } };
  if (message.method === "skills/list") {
    if (process.env.R3_FALLBACK === "1") {
      process.stdout.write(
        JSON.stringify({ id: message.id, error: { code: -32601, message: "forced fallback" } }) +
          "\n",
      );
      return;
    }
    result = {
      data: [
        {
          cwd: process.env.HOME,
          skills: [
            {
              name: "private-disabled",
              description: "disabled",
              path: path.join(home, "skills/private-disabled/SKILL.md"),
              enabled: false,
            },
            {
              name: "private-enabled",
              description: "enabled",
              path: path.join(home, "skills/private-enabled/SKILL.md"),
              enabled: true,
            },
          ],
          errors: [],
        },
      ],
    };
  }
  process.stdout.write(JSON.stringify({ id: message.id, result }) + "\n");
});
