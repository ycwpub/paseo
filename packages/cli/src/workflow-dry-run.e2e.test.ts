import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { createTestPaseoDaemon } from "../../server/src/server/test-utils/paseo-daemon.js";

const cliEntry =
  process.env.PASEO_WORKFLOW_DRY_RUN_CLI_ENTRY ??
  fileURLToPath(new URL("./index.ts", import.meta.url));
const tsxLoader = createRequire(import.meta.url).resolve("tsx");

async function verifyDryRun({
  entry,
  commandName,
  positiveControl,
  evidenceDir,
}: {
  entry: string;
  commandName: "run" | "dry-run";
  positiveControl: boolean;
  evidenceDir?: string;
}) {
  const root = await mkdtemp(join(tmpdir(), "paseo-workflow-dry-run-"));
  const daemon = await createTestPaseoDaemon({
    paseoHomeRoot: join(root, "home"),
    staticDir: join(root, "static"),
    agentClients: {},
    mcpEnabled: false,
    pluginsEnabled: false,
    relayEnabled: false,
    resumeOnStartup: false,
    autoArchiveAfterMerge: false,
  });
  try {
    expect([49418, 49417, 6767]).not.toContain(daemon.port);
    if (evidenceDir) await mkdir(evidenceDir, { recursive: true });
    const marker = join(root, "executed-marker");
    const scriptPath = join(daemon.paseoHome, "workflows", "dry-run.json");
    const definition = {
      apiVersion: "paseo.sh/workflow/v1",
      kind: "Workflow",
      version: 1,
      name: "Dry-run CLI acceptance",
      inputPresets: [{ id: "smoke", name: "Smoke", payload: { count: 1 } }],
      steps: [
        {
          id: "write",
          type: "bash",
          initialCommand: `printf '%s' executed > ${JSON.stringify(marker)}\noutput='{"data":{"count":2}}'`,
          inputSchema: {
            type: "object",
            required: ["count"],
            properties: { count: { type: "integer" } },
          },
          sideEffects: ["local_marker_write"],
          requiresWriteBack: true,
          rollbackHint: "Remove the local test marker",
        },
      ],
    };
    await writeFile(scriptPath, JSON.stringify(definition));
    const env = {
      ...process.env,
      HOME: join(root, "os-home"),
      CODEX_HOME: join(root, "os-home", ".codex"),
      CLAUDE_CONFIG_DIR: join(root, "os-home", ".claude"),
      PASEO_HOME: daemon.paseoHome,
      PASEO_HOST: "",
      PASEO_PROJECT_ID: "",
      PASEO_WORKSPACE_ID: "",
      PASEO_AGENT_ID: "",
    };
    let sequence = 0;
    async function cli(label: string, args: string[]) {
      // tsx uses module.register(), deprecated on Node 26; keep stderr exclusively CLI JSON.
      const argv = [
        "--disable-warning=DEP0205",
        ...(entry.endsWith(".ts") ? ["--import", tsxLoader] : []),
        entry,
        "workflow",
        ...args,
        "--host",
        `127.0.0.1:${daemon.port}`,
        "--json",
      ];
      const result = await new Promise<{
        code: number | null;
        signal: string | null;
        stdout: string;
        stderr: string;
      }>((resolve, reject) => {
        const child = spawn(process.execPath, argv, { env, timeout: 20_000 });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => {
          stdout += chunk.toString();
        });
        child.stderr.on("data", (chunk) => {
          stderr += chunk.toString();
        });
        child.on("error", reject);
        child.on("close", (code, signal) => resolve({ code, signal, stdout, stderr }));
      });
      if (evidenceDir) {
        await writeFile(
          join(evidenceDir, `${++sequence}-${label}.json`),
          JSON.stringify(
            {
              command: process.execPath,
              args: argv,
              paseoHome: daemon.paseoHome,
              ...result,
            },
            null,
            2,
          ),
        );
      }
      expect(result.signal, result.stderr).toBe(null);
      return result;
    }
    function preview(label: string, args: string[]) {
      return cli(label, [commandName, ...args, ...(commandName === "run" ? ["--dry-run"] : [])]);
    }
    async function snapshot() {
      return {
        runs: await daemon.daemon.workflowService.listRuns(),
        runDirectories: await readdir(join(daemon.paseoHome, "workflow-run-data")).catch(
          (error: unknown) => {
            if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
            throw error;
          },
        ),
        markerExists: existsSync(marker),
      };
    }
    const before = await snapshot();
    expect(before).toEqual({ runs: [], runDirectories: [], markerExists: false });
    const valid = await preview("valid-dry-run", [scriptPath, '{"count":2}']);
    expect(valid.code, valid.stderr).toBe(0);
    const plan = JSON.parse(valid.stdout);
    expect(plan).toMatchObject({
      dryRun: true,
      mode: "simulation",
      executesSteps: false,
      registersRun: false,
      sideEffects: ["local_marker_write"],
      requiresWriteBack: true,
      inputPayload: '{"count":2}',
      simulation: {
        status: "blocked",
        output: null,
        trace: [{ stepId: "write", status: "blocked" }],
      },
    });
    expect(plan).not.toHaveProperty("id");
    expect(plan).not.toHaveProperty("status");

    const preset = await preview("preset-dry-run", [scriptPath, "--preset", "smoke"]);
    expect(preset.code, preset.stderr).toBe(0);
    expect(JSON.parse(preset.stdout).inputPayload).toBe('{"count":1}');
    const override = await preview("override-dry-run", [
      scriptPath,
      '{"count":3}',
      "--preset",
      "smoke",
    ]);
    expect(override.code, override.stderr).toBe(0);
    expect(JSON.parse(override.stdout).inputPayload).toBe('{"count":3}');

    for (const [label, input] of [
      ["malformed", "{"],
      ["array", "[]"],
      ["null", "null"],
      ["missing-field", "{}"],
      ["wrong-type", '{"count":"bad"}'],
      ["unknown-field", '{"count":1,"extra":true}'],
    ]) {
      const invalid = await preview(label, [scriptPath, input]);
      expect(invalid.code, invalid.stdout).toBe(1);
      expect(JSON.parse(invalid.stderr).error.code).toBe("WORKFLOW_RUN_FAILED");
    }
    for (const [label, args] of [
      ["missing-input", []],
      ["missing-preset", ["--preset", "missing"]],
      ["bad-target", ['{"count":1}', "--node", "missing"]],
      ["bad-envelope", ['{"data":{"count":1}}', "--node", "write", "--input-type", "node-input"]],
    ] as const) {
      const invalid = await preview(label, [scriptPath, ...args]);
      expect(invalid.code, invalid.stdout).toBe(1);
      expect(JSON.parse(invalid.stderr).error.code).toBe("WORKFLOW_RUN_FAILED");
    }
    const background = await preview("background-conflict", [
      scriptPath,
      '{"count":1}',
      "--background",
    ]);
    expect(background.code, background.stdout).toBe(1);
    expect(background.stderr).toContain(
      commandName === "run" ? "--background cannot be used with --dry-run" : "unknown option",
    );
    const direct = JSON.stringify({
      data: { count: 4 },
      origin_input: { count: 1 },
      workflow: { var: {} },
      node: { var: {} },
    });
    const nodePreview = await preview("direct-node", [
      scriptPath,
      direct,
      "--node",
      "write",
      "--input-type",
      "node-input",
    ]);
    expect(nodePreview.code, nodePreview.stderr).toBe(0);
    expect(JSON.parse(nodePreview.stdout).targetInputMode).toBe("node_input");
    const invalidScript = join(root, "invalid-workflow.json");
    await writeFile(invalidScript, '{"version":1,"steps":[]}');
    const rejectedDefinition = await preview("invalid-definition", [invalidScript, "{}"]);
    expect(rejectedDefinition.code).toBe(1);

    const inspected = await cli("inspect-after-preview", ["inspect", scriptPath]);
    expect(inspected.code, inspected.stderr).toBe(0);
    const after = await snapshot();
    expect(after).toEqual(before);
    if (evidenceDir) {
      await writeFile(
        join(evidenceDir, "no-execution.json"),
        JSON.stringify(
          {
            port: daemon.port,
            entry,
            commandName,
            paseoHome: daemon.paseoHome,
            scriptPath,
            definition,
            before,
            after,
            simulationOnly: true,
            realExecutionClaimed: false,
          },
          null,
          2,
        ),
      );
    }

    if (positiveControl) {
      // Positive control proves the same fixture can execute and that the marker detects execution.
      const executed = await cli("normal-run-positive-control", ["run", scriptPath, '{"count":2}']);
      expect(executed.code, executed.stderr).toBe(0);
      expect(JSON.parse(executed.stdout).status).toBe("succeeded");
      expect(await readFile(marker, "utf8")).toBe("executed");
      expect(await daemon.daemon.workflowService.listRuns()).toHaveLength(1);
    }
  } finally {
    await daemon.close();
    await rm(root, { recursive: true, force: true });
    if (evidenceDir) {
      await writeFile(
        join(evidenceDir, "cleanup.json"),
        JSON.stringify(
          {
            port: daemon.port,
            isolatedHomeRemoved: !existsSync(root),
            daemonStopped: true,
          },
          null,
          2,
        ),
      );
    }
  }
}

it("real CLI dry-run validates input without executing steps or registering runs", async () => {
  await verifyDryRun({
    entry: cliEntry,
    commandName: "run",
    positiveControl: true,
    evidenceDir: process.env.PASEO_WORKFLOW_DRY_RUN_EVIDENCE_DIR,
  });
}, 60_000);

it.each(["run", "dry-run"] as const)(
  "compiled CLI %s validates input without any real runs or markers",
  async (commandName) => {
    const evidenceRoot = process.env.PASEO_WORKFLOW_DRY_RUN_EVIDENCE_DIR;
    await verifyDryRun({
      entry: fileURLToPath(new URL("../bin/paseo", import.meta.url)),
      commandName,
      positiveControl: false,
      evidenceDir: evidenceRoot ? join(evidenceRoot, commandName) : undefined,
    });
  },
  60_000,
);
