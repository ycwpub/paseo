# Byte edition desktop tests

For the common test setup, see [upstream testing](../testing.md).

## Managed browser egress

```bash
npm run test:e2e:browser-tabs --workspace=@getpaseo/desktop -- --managed-egress
```

This regression opens the internal browser through the Agent tool catalogue, toggles Host
enforcement, and checks the fixture upstream and the persisted Project audit. It also checks that
a previously advertised external workflow is unavailable while enforcement is enabled. Run it on a
Host with Project network isolation and the supported Claude provider installed. The test creates
an idle managed Agent without sending a model request.

## Local test build

1. Run `npm run typecheck` and `npm run lint`.
2. Run changed and directly related Vitest files with `--bail=1`.
3. Build with `npm run build:test --workspace=@getpaseo/desktop`.
4. Install `packages/desktop/release-test/mac-arm64/Paseo-Feishu-Test.app`.
5. Restart the test app and its desktop-managed daemon.
6. Run `node packages/desktop/e2e/packaged-app-smoke.js --app /Applications/Paseo-Feishu-Test.app` in an environment that can launch Electron and bind loopback ports.

Check output at least once per minute. If a build is quiet for five minutes, inspect its active
child command. If a test cannot bind loopback ports or reach its dependency registry, stop the
affected run and rerun the focused test in a suitable environment. Record typecheck, focused tests,
packaging, installation, daemon status, and packaged smoke separately.

CI runs the full workspace suite by default. For an explicitly requested local full run, ensure
loopback and dependency access, preserve the output, and impose a deadline.
