import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DoubaoAgentClient } from "./agent.js";
import type { AgentSession, AgentStreamEvent } from "../../agent-sdk-types.js";
import { createProjectToolAuditLaunchContext } from "../../../project-call-permissions/project-tool-audit-bridge.js";
import { resolveGlobalProjectConfigPath } from "../../../project/project-config-storage.js";
import { MAX_IMAGES_PER_PROMPT, MAX_SOURCE_BYTES } from "../../preprocess-image.js";

const image = {
  type: "image" as const,
  mimeType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
};

describe.skipIf(process.platform === "win32")("Doubao agent", () => {
  let root: string;
  let client: DoubaoAgentClient;
  let session: AgentSession | undefined;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "doubao-agent-test-"));
    const script = join(root, "fake.cjs");
    await writeFile(
      script,
      `
const fs=require('node:fs'); const args=process.argv.slice(2);
const emit=(v)=>console.log(JSON.stringify(v));
if(args.includes('model')) emit({result:{models:[{id:'m',name:'Model',is_default:true,efforts:['low'],default_effort:'low'}]}});
else if(args.includes('--export')) {
if(args.join(' ')!==['-C',${JSON.stringify(root)},'--export','123'].join(' ')) {console.error('invalid export argv');process.exit(1);}
console.log(JSON.stringify([{query:'old',response:'reply'}]));}
else if(args.includes('--list')) emit({result:{sessions:[{session_id:'123',cwd:${JSON.stringify(root)},title:'old',updated_at:'2026-12-01T10:00:00Z'}]}});
else {
let prompt='';process.stdin.setEncoding('utf8');process.stdin.on('data',s=>prompt+=s);
process.stdin.on('end',()=>{
const images=[...prompt.matchAll(/^Image \\d+: (.+)$/gm)].map(match=>{
const path=JSON.parse(match[1]);
return {path,data:fs.readFileSync(path).toString('base64'),mode:fs.statSync(path).mode&0o777,directoryMode:fs.statSync(require('node:path').dirname(path)).mode&0o777};
});
fs.appendFileSync(${JSON.stringify(join(root, "image-attempts.jsonl"))},JSON.stringify(images)+'\\n');
fs.writeFileSync(${JSON.stringify(join(root, "launch.json"))},JSON.stringify({args,prompt,images,env:process.env.DOUBAO_TEST_ENV}));
if(prompt.includes('pre-session-error')) {
emit({type:'result',is_error:true,error:{code:'interaction_required'},errors:['native approval unavailable']});
process.exit(1);
}
if(prompt.includes('startup-failure')) {
const path=${JSON.stringify(join(root, "attempts"))};
const count=fs.existsSync(path)?Number(fs.readFileSync(path,'utf8'))+1:1;
fs.writeFileSync(path,String(count));
if(prompt.includes('accepted-frame')) emit({type:'system',session_id:'123'});
if(count===1 || prompt.includes('always')) {
console.error('service_unavailable:连接共享服务超时');process.exit(1);
}
}
emit({type:'system',session_id:'123'});
if(prompt.includes('hang')) {setInterval(()=>{},1000);return;}
if(prompt.includes('missing-result')) return;
emit({type:'stream_event',message_id:'1',event:{type:'content_block_delta',delta:{type:'text_delta',text:'hello'}}});
emit({type:'assistant',message:{id:'1',content:[{type:'text',text:'hello'}]}});
emit({type:'result',is_error:prompt.includes('approval'),error:{code:'interaction_required'},errors:['needs approval'],message_id:'1',result:{type:'text',content:'hello'}});
}); }`,
    );
    client = new DoubaoAgentClient({
      logger: pino({ level: "silent" }),
      runtimeSettings: {
        command: { mode: "replace", argv: [process.execPath, script] },
        env: { DOUBAO_TEST_ENV: "runtime" },
      },
    });
  });
  afterEach(async () => {
    await session?.close();
    await rm(root, { recursive: true, force: true });
  });

  it("opts out of the authenticated collection egress proxy", () => {
    expect(client.skipsCollectionEgressProxy).toBe(true);
  });

  it("transports image bytes privately and removes them before the terminal event", async () => {
    session = await client.createSession({ provider: "doubao", cwd: root });
    let filesAtTerminal: boolean[] | undefined;
    session.subscribe((event) => {
      if (event.type === "turn_completed") {
        const launch = JSON.parse(readFileSync(join(root, "launch.json"), "utf8"));
        filesAtTerminal = [];
        for (const entry of launch.images) filesAtTerminal.push(existsSync(dirname(entry.path)));
      }
    });
    const result = await session.run([{ type: "text", text: "describe this" }, image]);
    expect(result.finalText).toBe("hello");
    expect(result.timeline[0]).toMatchObject({ type: "user_message", text: "describe this" });
    const launch = JSON.parse(await readFile(join(root, "launch.json"), "utf8"));
    expect(launch.prompt).toContain("Read");
    expect(launch.images).toMatchObject([{ data: image.data, mode: 0o600, directoryMode: 0o700 }]);
    expect(filesAtTerminal).toEqual([false]);
  });

  it("runs, resumes with native ID, and keeps instructions out of persisted user echoes", async () => {
    session = await client.createSession(
      {
        provider: "doubao",
        cwd: root,
        systemPrompt: "instructions",
        model: "m",
        thinkingOptionId: "low",
      },
      { env: { DOUBAO_TEST_ENV: "session" } },
    );
    const first = await session.run("hi", { clientMessageId: "client-1" });
    expect(first.finalText).toBe("hello");
    expect(first.timeline.filter((item) => item.type === "assistant_message")).toHaveLength(1);
    expect(first.timeline[0]).toMatchObject({
      type: "user_message",
      text: "hi",
      clientMessageId: "client-1",
    });
    const handle = session.describePersistence();
    expect(handle).toMatchObject({ provider: "doubao", nativeHandle: "123" });
    await session.close();
    session = await client.resumeSession(handle!, undefined, {
      env: { DOUBAO_TEST_ENV: "session" },
    });
    await session.run("again");
    const launch = JSON.parse(await readFile(join(root, "launch.json"), "utf8"));
    expect(launch.args).toEqual([
      "-C",
      root,
      "--resume",
      "123",
      "-p",
      "-",
      "--output-format",
      "stream-json",
      "--permission-mode",
      "ask_risky",
      "--model",
      "m",
      "--effort",
      "low",
    ]);
    expect(launch.prompt).toContain("instructions");
    expect(launch.env).toBe("session");
  });

  it.each([1, 2])("accepts image-only prompts with %i ordered images", async (count) => {
    session = await client.createSession({ provider: "doubao", cwd: root });
    const result = await session.run(Array.from({ length: count }, () => image));
    expect(result.timeline[0]).toMatchObject({ type: "user_message", text: "" });
    const launch = JSON.parse(await readFile(join(root, "launch.json"), "utf8"));
    expect(launch.images).toHaveLength(count);
    expect(new Set(launch.images.map((entry: { path: string }) => entry.path)).size).toBe(count);
    for (const entry of launch.images) {
      expect(entry.data).toBe(image.data);
      expect(existsSync(dirname(entry.path))).toBe(false);
    }
  });

  it.each([
    { name: "malformed base64", block: { ...image, data: "%%%" }, error: /base64/i },
    { name: "empty bytes", block: { ...image, data: "" }, error: /base64/i },
    { name: "invalid padding", block: { ...image, data: `${image.data}=` }, error: /base64/i },
    { name: "MIME mismatch", block: { ...image, mimeType: "image/jpeg" }, error: /MIME/i },
    { name: "unsupported raster", block: { ...image, mimeType: "image/svg+xml" }, error: /MIME/i },
    {
      name: "non-image bytes",
      block: { ...image, data: Buffer.from("text").toString("base64") },
      error: /MIME/i,
    },
  ])("rejects $name before launch and allows a fresh turn", async ({ block, error }) => {
    session = await client.createSession({ provider: "doubao", cwd: root });
    await expect(session.run([block])).rejects.toThrow(error);
    expect(existsSync(join(root, "launch.json"))).toBe(false);
    expect((await session.run("hi")).finalText).toBe("hello");
  });

  it("bounds image count and aggregate encoded bytes before launch", async () => {
    session = await client.createSession({ provider: "doubao", cwd: root });
    await expect(
      session.run(Array.from({ length: MAX_IMAGES_PER_PROMPT + 1 }, () => image)),
    ).rejects.toThrow(/100 images/i);
    await expect(
      session.run([{ ...image, data: "A".repeat(MAX_SOURCE_BYTES) }, image]),
    ).rejects.toThrow(/bytes/i);
    expect(existsSync(join(root, "launch.json"))).toBe(false);
  });

  it.each(["approval", "missing-result", "pre-session-error"])(
    "cleans images after native %s",
    async (text) => {
      session = await client.createSession({ provider: "doubao", cwd: root });
      await expect(session.run([{ type: "text", text }, image])).rejects.toThrow();
      const launch = JSON.parse(await readFile(join(root, "launch.json"), "utf8"));
      expect(launch.images).toHaveLength(1);
      expect(existsSync(dirname(launch.images[0].path))).toBe(false);
    },
  );

  it("keeps identical image files available through a startup retry", async () => {
    session = await client.createSession({ provider: "doubao", cwd: root });
    expect((await session.run([{ type: "text", text: "startup-failure" }, image])).finalText).toBe(
      "hello",
    );
    const attempts = (await readFile(join(root, "image-attempts.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toEqual(attempts[1]);
    expect(attempts[0][0].data).toBe(image.data);
    expect(existsSync(dirname(attempts[0][0].path))).toBe(false);
  });

  it("cancels image staging immediately without launching", async () => {
    session = await client.createSession({ provider: "doubao", cwd: root });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    await session.startTurn([image]);
    await session.interrupt();
    expect(events.filter((event) => event.type === "turn_canceled")).toHaveLength(1);
    expect(existsSync(join(root, "launch.json"))).toBe(false);
    expect((await session.run("hi")).finalText).toBe("hello");
  });

  it("cleans live image files on interruption before releasing turn ownership", async () => {
    session = await client.createSession({ provider: "doubao", cwd: root });
    const started = new Promise<void>((resolveStarted) => {
      session!.subscribe((event) => {
        if (event.type === "thread_started") resolveStarted();
      });
    });
    await session.startTurn([{ type: "text", text: "hang" }, image]);
    await started;
    const launch = JSON.parse(await readFile(join(root, "launch.json"), "utf8"));
    expect(existsSync(launch.images[0].path)).toBe(true);
    await session.interrupt();
    expect(existsSync(dirname(launch.images[0].path))).toBe(false);
    expect((await session.run("hi")).finalText).toBe("hello");
  });

  it("discovers catalog and imports native exported history", async () => {
    expect((await client.fetchCatalog({ scope: "global", force: true })).models[0].id).toBe("m");
    const listed = await client.listImportableSessions({ cwd: root });
    expect(listed[0].providerHandleId).toBe("123");
    const imported = await client.importSession(
      { providerHandleId: "123", cwd: root },
      {
        config: { provider: "doubao", cwd: root },
        storedConfig: { provider: "doubao", cwd: root },
      },
    );
    session = imported.session;
    expect(imported.timeline.map((entry) => entry.item)).toMatchObject([
      { type: "user_message", text: "old" },
      { type: "assistant_message", text: "reply" },
    ]);
  });
  it("matches the workspace filter through a filesystem symlink", async () => {
    const alias = join(root, "cwd-link");
    await symlink(root, alias, "dir");
    const sessions = await client.listImportableSessions({ cwd: alias });
    expect(sessions.map((entry) => entry.providerHandleId)).toEqual(["123"]);
  });
  it("fails unsupported controls and missing terminal results explicitly", async () => {
    await expect(
      client.createSession({ provider: "doubao", cwd: root }, { managedDelegatedEgress: true }),
    ).rejects.toThrow(/managed/i);
    await expect(
      client.createSession({
        provider: "doubao",
        cwd: root,
        mcpServers: { test: { type: "http", url: "http://localhost" } },
      }),
    ).rejects.toThrow(/MCP/);
    session = await client.createSession({ provider: "doubao", cwd: root });
    await expect(session.run("approval")).rejects.toThrow("needs approval");
    await expect(session.run("missing-result")).rejects.toThrow(/terminal result/);
    await expect(session.respondToPermission("id", { behavior: "allow" })).rejects.toThrow(
      /approval/i,
    );
  });
  it("awaits Project audit validation before creating or resuming a session", async () => {
    const context = createProjectToolAuditLaunchContext({
      paseoHome: root,
      projectId: "audit-project",
      provider: "doubao",
      rootPath: root,
      agentId: "audit-agent",
      cwd: root,
      hookCliPath: "paseo",
    });
    const configPath = resolveGlobalProjectConfigPath(root, "audit-project");
    await mkdir(dirname(configPath), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({ project: { permissions: { toolAudit: { enabled: true, rules: [] } } } }),
    );

    await expect(client.createSession({ provider: "doubao", cwd: root }, context)).rejects.toThrow(
      /enabled Project/,
    );
    await expect(
      client.resumeSession(
        { provider: "doubao", sessionId: "123", nativeHandle: "123", metadata: { cwd: root } },
        undefined,
        context,
      ),
    ).rejects.toThrow(/enabled Project/);
    await expect(readFile(join(root, "launch.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("rechecks Project audit policy before every turn and fails closed before spawning", async () => {
    const context = createProjectToolAuditLaunchContext({
      paseoHome: root,
      projectId: "audit-project",
      provider: "doubao",
      rootPath: root,
      agentId: "audit-agent",
      cwd: root,
      hookCliPath: "paseo",
    });
    session = await client.createSession({ provider: "doubao", cwd: root }, context);
    expect((await session.run("allowed")).finalText).toBe("hello");
    const previousLaunch = await readFile(join(root, "launch.json"), "utf8");
    const configPath = resolveGlobalProjectConfigPath(root, "audit-project");
    await mkdir(dirname(configPath), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({ project: { permissions: { toolAudit: { enabled: true, rules: [] } } } }),
    );

    await expect(session.run("blocked")).rejects.toThrow(/enabled Project/);
    expect(await readFile(join(root, "launch.json"), "utf8")).toBe(previousLaunch);

    await writeFile(configPath, "invalid");
    await expect(session.run("unverifiable")).rejects.toThrow(/Unable to read/);
    expect(await readFile(join(root, "launch.json"), "utf8")).toBe(previousLaunch);
  });
  it("cancels an active turn, releases ownership and permits a fresh turn", async () => {
    session = await client.createSession({ provider: "doubao", cwd: root });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    await session.startTurn("hang");
    await session.interrupt();
    expect(events.filter((event) => event.type === "turn_canceled")).toHaveLength(1);
    expect((await session.run("hi")).finalText).toBe("hello");
    await session.close();
    await expect(session.startTurn("hi")).rejects.toThrow(/closed/);
  });
  it("recovers one shared-service startup failure before any native frame", async () => {
    session = await client.createSession({ provider: "doubao", cwd: root });
    expect((await session.run("startup-failure")).finalText).toBe("hello");
    expect(await readFile(join(root, "attempts"), "utf8")).toBe("2");
  });
  it("never replays a turn that already received a native frame", async () => {
    session = await client.createSession({ provider: "doubao", cwd: root });
    await expect(session.run("startup-failure accepted-frame")).rejects.toThrow();
    expect(await readFile(join(root, "attempts"), "utf8")).toBe("1");
  });
  it("bounds shared-service recovery to one retry and preserves its diagnostic", async () => {
    session = await client.createSession({ provider: "doubao", cwd: root });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    await expect(session.run("startup-failure always")).rejects.toThrow();
    expect(await readFile(join(root, "attempts"), "utf8")).toBe("2");
    expect(events.find((event) => event.type === "turn_failed")).toMatchObject({
      diagnostic: expect.stringContaining("service_unavailable:"),
    });
  });
  it("recovers empty buffered invocation output and does not retry populated output", async () => {
    const result = await client.invoke({
      args: ["-C", root, "-p", "-"],
      cwd: root,
      input: "startup-failure",
      timeoutMs: 1000,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('"type":"result"');
    expect(await readFile(join(root, "attempts"), "utf8")).toBe("2");
    await writeFile(join(root, "attempts"), "0");
    const accepted = await client.invoke({
      args: ["-C", root, "-p", "-"],
      cwd: root,
      input: "startup-failure accepted-frame",
      timeoutMs: 1000,
    });
    expect(accepted.exitCode).toBe(1);
    expect(await readFile(join(root, "attempts"), "utf8")).toBe("1");
  });
  it("preserves native errors and codes received before a session is allocated", async () => {
    session = await client.createSession({ provider: "doubao", cwd: root });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    await expect(session.run("pre-session-error")).rejects.toThrow("native approval unavailable");
    expect(session.id).toBeNull();
    expect(events.find((event) => event.type === "turn_failed")).toMatchObject({
      error: "native approval unavailable",
      code: "interaction_required",
    });
  });
});
