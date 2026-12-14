import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
export { refineRecords } from "./refined-record-validation.mjs";

/** Keep generation stable across typechecks, builds and the repository format check. */
export function formatGeneratedValidation(packageRoot) {
  const paths = [
    "codegen/generated/ws-outbound.compile.ts",
    "src/generated/validation/ws-outbound-schema-metadata.ts",
    "src/generated/validation/message-defaults.ts",
  ].map((path) => resolve(packageRoot, path));
  execFileSync("npm", ["run", "format:files", "--", ...paths], {
    cwd: resolve(packageRoot, "../.."),
    stdio: "pipe",
  });
}
