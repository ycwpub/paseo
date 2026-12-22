export const UPSTREAM_BASELINE_SHA = "f8691c480fa52464e636fd61be9b5b6afc6bd5e7";
// Owner-authorized on 2026-12-12: freeze AgentDock integration debt at 479.
// The 44 additional paths are recorded in the extension development standard.
// Owner-authorized on 2026-12-13: admit the 13 message queue ordering paths at 492.
// Owner-authorized on 2026-12-18: admit packages/protocol/src/schedule/rpc-schemas.ts
// (six additive lines registering models/speed/planMode on the schedule update schema) at 493.
// Owner-authorized on 2026-12-18: align the legacy ceiling with the existing feature_paseo baseline
// count of 494 when merging model sources; the feature adds no upstream-owned file.
// Owner-authorized on 2026-12-19: align the legacy ceiling with the existing feature_paseo baseline
// count of 496 when merging lark-meeting-matters; the feature adds no new upstream-owned file.
// Owner-authorized on 2026-12-19: align the legacy ceiling with the existing feature_paseo baseline
// count of 499 before adding browser e2e coverage; the feature adds no new upstream-owned file.
// Owner-authorized on 2026-12-20: raise the frozen ceiling from 499 to 507 for ordinary-session
// model-scenario selection wiring in the model picker and profile picker hook.
// Owner-authorized on 2026-12-21: align the legacy ceiling with the existing feature_paseo baseline
// count of 513 when merging host CPU/disk tabs and process classification; the feature adds no
// new upstream-owned file.
// Owner-authorized on 2026-12-21: align the legacy ceiling with the existing feature_paseo baseline
// count of 515 after the model-review merge and admit adapting the upstream i18n startup test to
// the branch's Simplified Chinese default at 516.
// Align the legacy ceiling with the existing feature_paseo baseline count of 517 after merging
// daemon resource refresh.
// Owner-authorized on 2026-12-22: align the legacy ceiling with the existing feature_paseo
// baseline count of 518 after merging workbench, aggregator, and pairing issues; this fix adds no
// new upstream-owned file.
// Owner-authorized on 2026-12-22: align the legacy ceiling with the existing feature_paseo
// baseline count of 522 when merging lark command review and recovery skip; the features add no
// new upstream-owned file.
// Owner-authorized on 2026-12-22: raise the ceiling from 522 to 525 for session-locate-workspace
// sidebar/workspace tab wiring; the three additional upstream-owned paths are recorded in the
// standard.
// Repay the three pairing paths, 21 matrix paths, and two UI gap paths recorded in the standard,
// then reduce toward 384, 381, 360, 358, 273, and 100. All budget checks remain enabled.
export const LEGACY_CONFLICT_FILE_CEILING = 525;

export function parseNameStatus(output) {
  const fields = output.split("\0");
  const changes = [];

  for (let index = 0; index < fields.length; ) {
    const status = fields[index];
    index += 1;
    if (!status) continue;

    if (status.startsWith("R") || status.startsWith("C")) {
      const from = fields[index];
      const to = fields[index + 1];
      index += 2;
      if (from && to) changes.push({ status, paths: [from, to] });
      continue;
    }

    const path = fields[index];
    index += 1;
    if (path) changes.push({ status, paths: [path] });
  }

  return changes;
}

export function collectUpstreamOwnedChanges(changes, upstreamPaths) {
  const paths = new Set();
  for (const change of changes) {
    for (const path of change.paths) {
      if (upstreamPaths.has(path)) paths.add(path);
    }
  }
  return [...paths].sort();
}

export function excludeEquivalentRestoredDeletions(changes, isEquivalentRestoration) {
  return changes.filter((change) => {
    if (change.status !== "D" || change.paths.length !== 1) return true;
    return !isEquivalentRestoration(change.paths[0]);
  });
}

export function parseFileBudgetArguments(argv) {
  const options = {
    upstream: UPSTREAM_BASELINE_SHA,
    maxModified: 100,
    legacyCeiling: LEGACY_CONFLICT_FILE_CEILING,
    cached: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    switch (argument) {
      case "--upstream":
        options.upstream = requireValue(argv, ++index, argument);
        break;
      case "--max-modified":
        options.maxModified = parseMaximum(requireValue(argv, ++index, argument));
        break;
      case "--legacy-ceiling":
        options.legacyCeiling = parseMaximum(requireValue(argv, ++index, argument));
        break;
      case "--cached":
        options.cached = true;
        break;
      case "--ref":
        options.ref = requireValue(argv, ++index, argument);
        break;
      default:
        throw new Error(`Unknown argument: ${argument}`);
    }
  }
  if (options.cached && options.ref) throw new Error("--cached and --ref are mutually exclusive");

  return options;
}

function requireValue(argv, index, argument) {
  const value = argv[index];
  if (!value) throw new Error(`${argument} requires a value`);
  return value;
}

function parseMaximum(value) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid --max-modified value: ${value}`);
  }
  return parsed;
}
