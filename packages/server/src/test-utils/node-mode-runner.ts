import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export async function writeNodeModeRunnerFixture(
  directory: string,
  kind: "bamboo" | "argos",
  auditPayload: Record<string, unknown>,
): Promise<string> {
  const runnerPath = path.join(directory, `${kind}-runner.mjs`);
  const sourceDirectory = new URL(
    `../../../../skills/life-settle-ai-assistant/scripts/${kind === "bamboo" ? "bamboo" : "argos_alarm"}/`,
    import.meta.url,
  );
  let contract = "";
  if (kind === "bamboo") {
    await copyFile(
      new URL("bamboo-alert-runner-contracts.mjs", sourceDirectory),
      path.join(directory, "bamboo-alert-runner-contracts.mjs"),
    );
  } else {
    const source = await readFile(new URL("argos-alarm-runner.mjs", sourceDirectory), "utf8");
    contract = [...source.matchAll(/subcommand === "[^"]+"/gu)]
      .map(([match]) => `// ${match}`)
      .join("\n");
  }
  await writeFile(
    runnerPath,
    `${contract}
import { writeFile } from "node:fs/promises";
if (process.env.ELECTRON_RUN_AS_NODE !== "1") process.exit(0);
const output = process.argv[process.argv.indexOf("--output-file") + 1];
await writeFile(output, JSON.stringify({
  ...${JSON.stringify(auditPayload)},
  launch_environment: {
    node_mode: process.env.ELECTRON_RUN_AS_NODE,
    profile: process.env.BYTEDCLI_PROFILE,
    proxy_port: process.env.PASEO_PROJECT_PROXY_PORT,
    runtime_mode: process.env.PASEO_NODE_ENV ?? null,
  },
}));
`,
    "utf8",
  );
  return runnerPath;
}
