import { expect, test } from "vitest";
import { createAuthorizedCommandPort } from "./command-port.js";
import { createRemoteIMessageConnector } from "./remote-imessage.js";

test("authorized remote command process maps Persona wire batches without local Mac paths", async () => {
  let allowed = true;
  const port = createAuthorizedCommandPort({
    authorize: () => allowed,
    command: (method, args) => ({
      file: process.execPath,
      args: [
        "-e",
        'const r=JSON.parse(process.argv[1]); if(r.method!=="connector.changes"||r.args.id!=="imessage") process.exit(2); process.stdout.write(JSON.stringify({batches:[{chat:{id:"imessage-abcdefabcdef",name:"Family"},messages:[{id:"m",at:"2026-12-12T00:00:00Z",kind:"message",from_me:true,reply_to:"root",text:"original",attachments:[{name:"proof",mime:"text/plain",size:4}]}]}],next:"1",more:false}));',
        JSON.stringify({ method, args }),
      ],
    }),
  });
  const source = createRemoteIMessageConnector({ id: "remote", account: "mac", port });
  const page = await source.readPage({ cursor: null, limit: 10 });
  expect(page.events[0]).toMatchObject({
    body: "original",
    provenance: {
      fromSelf: true,
      threadId: "imessage-abcdefabcdef",
      chats: ["imessage-abcdefabcdef"],
      deleted: false,
    },
    attachments: [{ name: "proof", size: 4 }],
  });
  expect(page.events[0]?.attachments[0]?.url).not.toContain("file:");
  allowed = false;
  await expect(source.readPage({ cursor: null, limit: 10 })).rejects.toThrow(/revoked/);
  const bad = createAuthorizedCommandPort({
    authorize: () => true,
    command: () => ({ file: process.execPath, args: ["-e", 'process.stdout.write("not json")'] }),
  });
  await expect(bad.call("connector.changes", {})).rejects.toThrow();
  const fail = createAuthorizedCommandPort({
    authorize: () => true,
    command: () => ({ file: process.execPath, args: ["-e", "process.exit(3)"] }),
  });
  await expect(fail.call("connector.changes", {})).rejects.toThrow(/failed/);
});

test("remote wire preserves all chats, sender and withdrawals; catalog/history/search validate real shapes", async () => {
  const source = createRemoteIMessageConnector({
    id: "remote",
    account: "mac",
    port: createAuthorizedCommandPort({
      authorize: () => true,
      command: (method, args) => ({
        file: process.execPath,
        args: [
          "-e",
          `
      const {method,args}=JSON.parse(process.argv[1]);
      const chat={id:"imessage-abcdefabcdef",name:"Family",members:[],services:["iMessage"],last:"2026-12-12T00:00:00Z"};
      const message={id:"1",at:chat.last,kind:"message",sender:{handle:"friend@example.com"},text:"withdrawn bytes",unsent:true,reply_to:"preview not an id",attachments:[{name:"secret",size:5}]};
      if(args.keep!=="all") process.exit(7);
      let result;
      if(method==="connector.changes") result={batches:[{chat,messages:[message]},{chat:{...chat,id:"imessage-000000000001"},messages:[message]}],next:"1"};
      else if(method==="connector.chats") result={chats:[chat],more:false};
      else if(method==="connector.older") result={chat,messages:[message],before:"1",more:true};
      else if(method==="connector.search") result={hits:[{chat,message}]};
      else process.exit(8);
      process.stdout.write(JSON.stringify(result));
    `,
          JSON.stringify({ method, args }),
        ],
      }),
    }),
  });
  const page = await source.readPage({ cursor: null, limit: 10 });
  expect(page.events).toHaveLength(1);
  expect(page.events[0]).toMatchObject({
    body: "Message withdrawn",
    attachments: [],
    provenance: {
      sender: "friend@example.com",
      fromSelf: false,
      threadId: "imessage-000000000001",
      deleted: true,
      chats: ["imessage-000000000001", "imessage-abcdefabcdef"],
    },
    raw: { reply_to: "preview not an id", chats: [{ name: "Family" }, { name: "Family" }] },
  });
  expect(await source.threads!({})).toMatchObject({ chats: [{ name: "Family" }] });
  expect(await source.history!({ chat: "imessage-abcdefabcdef", limit: 1 })).toMatchObject({
    before: "1",
    more: true,
  });
  expect(await source.search!({ query: "original", days: 300 })).toMatchObject({
    hits: [{ message: { id: "1" } }],
  });
  await expect(source.history!({ chat: "../../bad" })).rejects.toThrow();
  const bad = createRemoteIMessageConnector({
    id: "bad",
    account: "mac",
    port: createAuthorizedCommandPort({
      authorize: () => true,
      command: () => ({ file: process.execPath, args: ["-e", 'process.stdout.write("{}")'] }),
    }),
  });
  await expect(bad.threads!({})).rejects.toThrow();
  const abort = new AbortController();
  abort.abort();
  await expect(
    source.readPage({ cursor: null, limit: 10, signal: abort.signal }),
  ).rejects.toThrow();
});
