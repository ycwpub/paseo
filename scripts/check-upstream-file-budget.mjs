#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { isThinIntegration } from "./thin-integration.mjs";
import {
  collectUpstreamOwnedChanges,
  excludeEquivalentRestoredDeletions,
  parseFileBudgetArguments,
  parseNameStatus,
} from "./upstream-file-budget.mjs";

function git(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function currentBranch() {
  return git(["branch", "--show-current"]).trim();
}

function listUpstreamPaths(upstream) {
  return new Set(git(["ls-tree", "-r", "--name-only", "-z", upstream]).split("\0").filter(Boolean));
}

function regularAddedPaths(compare, changes) {
  const additions = new Set(
    changes.filter(({ status }) => status === "A").map(({ paths }) => paths[0]),
  );
  const fields = git(["diff", "--raw", "-z", "--diff-filter=A", "--no-renames", ...compare]).split(
    "\0",
  );
  const regular = new Set();
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [metadata, path] = fields.slice(index, index + 2);
    if (/^:000000 100(?:644|755) /u.test(metadata) && additions.has(path)) regular.add(path);
  }
  return regular;
}

function comparison(options) {
  if (options.ref) {
    return [
      options.upstream,
      git(["rev-parse", "--verify", "--end-of-options", `${options.ref}^{commit}`]).trim(),
    ];
  }
  return [...(options.cached ? ["--cached"] : []), options.upstream];
}

function readChanges(options, compare) {
  const changes = parseNameStatus(
    git(["diff", "--name-status", "-z", "--find-renames", ...compare]),
  );
  if (options.cached || options.ref) return changes;

  return excludeEquivalentRestoredDeletions(changes, (path) => {
    if (!existsSync(path)) return false;
    try {
      const worktreeBlob = git(["hash-object", "--", path]).trim();
      const upstreamBlob = git(["rev-parse", `${options.upstream}:${path}`]).trim();
      return worktreeBlob === upstreamBlob;
    } catch {
      return false;
    }
  });
}

function readComparedSource(path, options, compare) {
  if (options.ref) return git(["show", `${compare[1]}:${path}`]);
  if (options.cached) return git(["show", `:${path}`]);
  return readFileSync(path, "utf8");
}

function exemptThinIntegrations(changes, upstreamPaths, options, compare) {
  const addedPaths = regularAddedPaths(compare, changes);
  const trackedPaths = options.ref
    ? listUpstreamPaths(compare[1])
    : new Set(git(["ls-files", "-z"]).split("\0").filter(Boolean));
  // Keep baseline candidates in the ambiguity check too, including moves away from old paths.
  const knownPaths = new Set([...upstreamPaths, ...trackedPaths]);
  const modified = new Set(
    changes.filter(({ status }) => status === "M").map(({ paths }) => paths[0]),
  );
  const exempt = new Set();
  const stats = git(["diff", "--numstat", "-z", "--no-renames", ...compare]);
  for (const entry of stats.split("\0")) {
    const match = /^([1-4])\t0\t(.+)$/su.exec(entry);
    if (!match) continue;
    const [, additions, path] = match;
    if (
      !modified.has(path) ||
      !upstreamPaths.has(path) ||
      git(["--literal-pathspecs", "diff", "--summary", ...compare, "--", path]).trim()
    )
      continue;
    const before = git(["show", `${options.upstream}:${path}`]);
    const after = readComparedSource(path, options, compare);
    if (
      isThinIntegration({
        path,
        before,
        after,
        addedPaths,
        knownPaths,
        additions: Number(additions),
        deletions: 0,
      })
    ) {
      exempt.add(path);
      console.log(`feature_paseo thin integration exempt (${additions} lines): ${path}`);
    }
  }
  return changes.filter(({ status, paths }) => status !== "M" || !exempt.has(paths[0]));
}

function main() {
  const options = parseFileBudgetArguments(process.argv.slice(2));
  if (!options.ref && currentBranch() !== "feature_paseo") {
    console.log("feature_paseo file budget: skipped outside feature_paseo");
    return;
  }

  const upstreamPaths = listUpstreamPaths(options.upstream);
  const compare = comparison(options);
  const changes = exemptThinIntegrations(
    readChanges(options, compare),
    upstreamPaths,
    options,
    compare,
  );
  const modifiedPaths = new Set(collectUpstreamOwnedChanges(changes, upstreamPaths));
  const sortedModifiedPaths = [...modifiedPaths].sort();
  const summary = `${sortedModifiedPaths.length}/${options.maxModified}`;

  if (sortedModifiedPaths.length <= options.maxModified) {
    console.log(`feature_paseo upstream-owned file budget: ${summary}`);
    return;
  }

  if (sortedModifiedPaths.length <= options.legacyCeiling) {
    console.warn(
      `feature_paseo upstream-owned migration debt: ${summary}; ` +
        `hard legacy ceiling ${options.legacyCeiling}`,
    );
    console.warn(
      "Reduce this debt by extracting feature modules and removing obsolete shared-file edits.",
    );
    return;
  }

  console.error(`feature_paseo upstream-owned file budget exceeded: ${summary}`);
  console.error(`Legacy migration ceiling exceeded: ${options.legacyCeiling}`);
  console.error(
    "Move implementation and tests into new feature-owned files; keep upstream files as thin wiring.",
  );
  for (const path of sortedModifiedPaths) console.error(`- ${path}`);
  process.exitCode = 1;
}

try {
  main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`feature_paseo file budget check failed: ${message}`);
  process.exitCode = 1;
}
