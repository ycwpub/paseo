import { writeFile } from "node:fs/promises";
import path from "node:path";

const ARGOS_FIXTURE_COMMANDS = [
  "prepare-single-troubleshoot-data",
  "publish-troubleshooting-doc",
  "publish-sop-doc",
  "validate-result-dir",
  "close-ready-work-items",
  "auto-troubleshoot-drain",
  "render-run-report",
] as const;

export async function writeNodeModeRunnerFixture(
  directory: string,
  kind: "bamboo" | "argos",
  auditPayload: Record<string, unknown>,
): Promise<string> {
  const runnerPath = path.join(directory, `${kind}-runner.mjs`);
  const contract =
    kind === "argos"
      ? ARGOS_FIXTURE_COMMANDS.map((command) => `// subcommand === "${command}"`).join("\n")
      : "";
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
