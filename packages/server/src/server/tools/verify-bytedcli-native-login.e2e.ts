import assert from "node:assert/strict";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createBytedcliLoginProfile } from "@getpaseo/protocol/tools/cli-login-profiles";
import { createTestPaseoDaemon } from "../test-utils/paseo-daemon.js";
import { DaemonClient } from "../test-utils/daemon-client.js";

// Manual bounded verification: existing user credentials are queried, never reauthorized.
const daemon = await createTestPaseoDaemon({ pluginsEnabled: false, mcpEnabled: false });
const client = new DaemonClient({
  url: `ws://127.0.0.1:${daemon.port}/ws`,
  appVersion: "0.19.2",
  clientType: "cli",
});
try {
  await client.connect();
  await client.fetchAgents({ subscribe: {} });
  assert.equal(client.getLastServerInfoMessage()?.features?.cliLoginBytedcli, true);
  const profile = createBytedcliLoginProfile(process.env.BYTEDCLI_EXECUTABLE ?? "bytedcli");
  assert.equal((await client.saveCliLoginProfile(profile)).error, null);
  assert.equal((await client.listCliLoginProfiles()).profiles[0]?.adapter, "bytedcli");
  const status = await client.runCliLoginProfile(profile.id, "status");
  const credential = await client.runCliLoginProfile(profile.id, "credential");
  assert.equal(status.result?.loginState, "authenticated");
  assert.equal(credential.result?.loginState, "authenticated");
  assert.equal(credential.result?.stderr, "");
  assert.match(credential.result?.stdout ?? "", /账号：/);

  const command = join(daemon.paseoHome, "fixture-bytedcli");
  const marker = join(daemon.paseoHome, "fixture-authorized");
  const secret = "fixture-private-completion-token";
  await writeFile(
    command,
    `#!${process.execPath}\nconst fs = require('node:fs');\nconst args = process.argv.slice(2);\nlet data;\nif (args.includes('--begin')) data = {login_status:'pending',complete_token:${JSON.stringify(secret)},verification_uri_complete:'https://login.example.com/verify?code=abcd'};\nelse if(args.includes('--complete')) {if(args.at(-1)!==${JSON.stringify(secret)}) process.exit(3); fs.writeFileSync(${JSON.stringify(marker)},'ok'); data={status:'success'};}\nelse data={authenticated:fs.existsSync(${JSON.stringify(marker)})};\nconsole.log(JSON.stringify({status:'success',data}));\n`,
  );
  await chmod(command, 0o700);
  const fixture = { ...createBytedcliLoginProfile(command), id: "fixture" };
  assert.equal((await client.saveCliLoginProfile(fixture)).error, null);
  const login = await client.runCliLoginProfile(fixture.id, "login");
  assert.equal(login.result?.loginState, "pending");
  assert.equal(JSON.stringify(login).includes(secret), false);
  const refresh = await client.runCliLoginProfile(fixture.id, "refresh");
  assert.equal(refresh.result?.loginState, "authenticated");
  assert.equal(JSON.stringify(refresh).includes(secret), false);
  console.log(
    JSON.stringify({
      port: daemon.port,
      capability: true,
      realStatus: status.result?.loginState,
      realCredential: credential.result?.loginState,
      accountSummary: true,
      fixtureLogin: login.result?.loginState,
      fixtureRefresh: refresh.result?.loginState,
      privateTokenWithheld: true,
    }),
  );
} finally {
  await client.close();
  await daemon.close();
}
