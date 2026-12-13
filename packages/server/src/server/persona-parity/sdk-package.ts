import path from "node:path";
import { createHash } from "node:crypto";
import sdkBundle from "./sdk-bundle.json" with { type: "json" };
import { z } from "zod";
import { PersonaManifestSchema } from "@getpaseo/protocol/extension-compatibility";
import { importPersonaManifest } from "../extension-compatibility/persona.js";

/** Builds the actual bundled Node SDK; never installs a dependency or runs submitted source. */
export async function preparePersonaSdk(raw: unknown) {
  const input = z
    .strictObject({ manifest: PersonaManifestSchema, platform: z.string().min(1).max(80) })
    .parse(raw);
  const imported = importPersonaManifest(input.manifest, input.platform, {});
  const entry = imported.manifest.command;
  if (entry[0] !== "node" || entry.length !== 2 || !/^[a-z0-9_-]+\.cjs$/.test(entry[1]!))
    throw new Error("SDK preparation requires node and a single retained CJS entry");
  const bytes = Buffer.from(sdkBundle.source);
  if (bytes.length > 700000) throw new Error("SDK package exceeds budget");
  const program = `const { servePersonaProgram } = require('./sdk.cjs');\nservePersonaProgram(${JSON.stringify({ id: input.manifest.id, version: input.manifest.version, manifest: input.manifest })});\n`;
  const files = [
    {
      path: "sdk.cjs",
      bytesBase64: Buffer.from(bytes).toString("base64"),
      sha256: createHash("sha256").update(bytes).digest("hex"),
      executable: false,
    },
    ...[
      { path: entry[1]!, body: program },
      { path: "persona.json", body: JSON.stringify(input.manifest) },
      { path: "NOTICE.txt", body: sdkBundle.notice },
      {
        path: "package.json",
        body: JSON.stringify({
          name: input.manifest.id,
          version: input.manifest.version,
          private: true,
          type: "commonjs",
          scripts: { start: `node ${entry[1]}` },
        }),
      },
    ].map((file) => ({
      path: file.path,
      bytesBase64: Buffer.from(file.body).toString("base64"),
      sha256: createHash("sha256").update(file.body).digest("hex"),
      executable: false,
    })),
  ];
  return {
    manifest: imported.manifest,
    files,
    dependencies: [],
    platform: input.platform,
    installed: false,
    prepared: true,
    sdk: "node-stdio-v1",
    entry: path.posix.normalize(entry[1]!),
  };
}
