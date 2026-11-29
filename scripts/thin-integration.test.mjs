import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isThinIntegration } from "./thin-integration.mjs";

const source = "src/entry.ts";
const added = new Set(["src/feature.ts"]);
const baseline = 'import { original } from "./existing.js";\noriginal();\n';

function qualifies(lines, before = baseline, files = added, path = source) {
  return isThinIntegration({
    path,
    before,
    after: `${lines}${before}`,
    addedPaths: files,
    additions: lines.split("\n").length - 1,
    deletions: 0,
  });
}

test("exempts one to four standalone integration lines for new modules", () => {
  assert(qualifies('export { run } from "./feature.js";\n'));
  assert(qualifies('import {\n  run,\n} from "./feature.js";\nrun();\n'));
  assert(!qualifies('import {\n  run,\n} from "./feature.js";\n\nrun();\n'));
  assert(!qualifies('export { run } from "./existing.js";\n'));
  assert(!qualifies('export { run } from "./feature.js";\n', baseline, new Set()));
});

test("keeps edits to existing code and additions containing independent behavior in budget", () => {
  assert(!qualifies('import { run } from "./feature.js";\nthrow new Error("stop");\n'));
  assert(!qualifies('import { run } from "./feature.js";\nrun(process.exit());\n'));
  assert(!qualifies('// extra comment\nexport { run } from "./feature.js";\n'));
  assert(
    !isThinIntegration({
      path: source,
      before: baseline,
      after: baseline.replace("original();", "run();"),
      addedPaths: added,
      additions: 1,
      deletions: 1,
    }),
  );
});

test("recognizes simple JSX mounting but not new conditions or props with executable logic", () => {
  const before = "const view = <main>\n</main>;\n";
  const connect = 'import { View } from "./feature.js";\n';
  const input = { path: "src/entry.tsx", before, addedPaths: added, additions: 2, deletions: 0 };
  const mount = (line) => `${connect}${before.replace("</main>", `  ${line}\n</main>`)}`;
  assert(isThinIntegration({ ...input, after: mount("<View enabled />") }));
  assert(!isThinIntegration({ ...input, after: mount("<View enabled={runPolicy()} />") }));
  assert(!isThinIntegration({ ...input, after: mount("{enabled && <View />}") }));
  assert(
    !isThinIntegration({ ...input, after: mount("<view />").replace("{ View }", "{ view }") }),
  );
});

test("keeps ambiguous module resolution and shadowed component names in budget", () => {
  const before = "function render(View: Component) {\n  return <main>\n  </main>;\n}\n";
  const after = `import { View } from "./feature.js";\n${before.replace(
    "  </main>",
    "    <View />\n  </main>",
  )}`;
  assert(
    !isThinIntegration({
      path: "src/entry.tsx",
      before,
      after,
      addedPaths: added,
      additions: 2,
      deletions: 0,
    }),
  );
  assert(
    !isThinIntegration({
      path: source,
      before: baseline,
      after: `export { run } from "./feature.js";\n${baseline}`,
      addedPaths: added,
      knownPaths: new Set([...added, "src/feature.js"]),
      additions: 1,
      deletions: 0,
    }),
  );
});

test("checks Git worktree, staged, and candidate snapshots without treating renames as additions", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "paseo-budget-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const put = (path, content) => writeFileSync(join(cwd, path), content);
  const entry = "export const core = true;\n";
  git("init", "-q", "-b", "feature_paseo");
  git("config", "user.name", "Budget fixture");
  git("config", "user.email", "test@example.invalid");
  git("config", "core.hooksPath", "/dev/null");
  for (const path of ["entry.ts", "rename-entry.ts", "link-entry.ts", "large-entry.ts"])
    put(path, entry);
  put("existing.ts", "export const moved = 'baseline';\n");
  git("add", ".");
  git("commit", "-qm", "Baseline");
  const baselineRef = git("rev-parse", "HEAD");
  const script = fileURLToPath(new URL("./check-upstream-file-budget.mjs", import.meta.url));
  const run = (...args) => {
    const result = spawnSync(
      process.execPath,
      [script, "--upstream", baselineRef, "--max-modified", "0", "--legacy-ceiling", "0", ...args],
      { cwd, encoding: "utf8" },
    );
    assert.ifError(result.error);
    return result;
  };
  put("feature.ts", "export const feature = 'new';\n");
  put("entry.ts", `${entry}export { feature } from "./feature.js";\n`);
  assert.equal(run().status, 1, "untracked modules do not qualify");
  git("add", "entry.ts", "feature.ts");
  assert.equal(run("--cached").status, 0);
  put("entry.ts", `${entry}export { feature } from "./feature.js";\nthrow new Error("changed");\n`);
  assert.equal(run().status, 1);
  assert.equal(run("--cached").status, 0);
  git("commit", "-qm", "Add feature");
  git("switch", "-qc", "candidate");
  assert.equal(run("--ref", "HEAD").status, 0);

  git("mv", "existing.ts", "renamed.ts");
  put("rename-entry.ts", `${entry}export { moved } from "./renamed.js";\n`);
  symlinkSync("feature.ts", join(cwd, "link.ts"));
  put("link-entry.ts", `${entry}export { feature } from "./link.js";\n`);
  put(
    "large-entry.ts",
    `${entry}export {\n  feature,\n  feature as another,\n  feature as third,\n} from "./feature.js";\n`,
  );
  git("add", "rename-entry.ts", "link.ts", "link-entry.ts", "large-entry.ts");
  git("commit", "-qm", "Add ineligible changes");
  const result = run("--ref", "HEAD");
  assert.equal(result.status, 1);
  for (const path of ["rename-entry.ts", "link-entry.ts", "large-entry.ts", "existing.ts"]) {
    assert.ok(result.stderr.includes(`- ${path}\n`), result.stderr);
  }
});
