import protobuf from "protobufjs";
import { expect, it, vi } from "vitest";
import { LarkProtocolClient } from "./client.js";
import { decodePacket, encodePacket } from "./proto.js";

// Independent field numbers from installed Lark 147 pb_server.desc, not lark.proto.
const root = protobuf.parse(
  `syntax="proto2";
message Request { optional int32 scene=1; optional string user_id=2; optional int32 source=5; }
message Response { optional Profile profile=1; optional Chatter chatter=2; optional Permission permission=4; }
message Permission { optional bool can_not_find=3; }
message Chatter { optional string id=1; optional string name=2; optional string avatarUrl=5; optional int32 type=9; optional string email=25; optional string enterpriseEmail=35; }
message Profile { repeated Field fields=3; }
message Field { optional string key=1; optional bool visible=3; optional int32 field_value_type=5; optional bytes field_val=6; optional string str_field_val=7; }
message Department { repeated Path department_paths=1; }
message Path { repeated Node department_nodes=1; optional bool accessible=2; optional I18n no_access_description=4; }
message Node { optional I18n department_name=1; optional string department_id=2; }
message I18n { optional string default_val=1; map<string,string> i18n_vals=2; }
`,
  { keepCase: true },
).root;
const encode = (name: string, value: object) => {
  const type = root.lookupType(name);
  return Buffer.from(type.encode(type.fromObject(value)).finish());
};
const id = "7400000000000000001";
const chatter = {
  id,
  name: "Person",
  avatarUrl: "https://example.com/a.png",
  email: "person@example.com",
  type: 1,
};
const department = (paths: object[]) => ({
  key: "department",
  visible: true,
  field_value_type: 100,
  field_val: encode("Department", { department_paths: paths }),
});
const node = (name: string) => ({ department_name: { default_val: name }, department_id: "dept" });
function fixture(reply: object, status = 0) {
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    const packet = decodePacket(Buffer.from(init!.body as Uint8Array));
    expect(packet.cmd).toBe(5031);
    const type = root.lookupType("Request");
    expect(type.toObject(type.decode(packet.payload!))).toEqual({
      scene: 1,
      user_id: id,
      source: 1,
    });
    expect(init?.headers).toMatchObject({
      "x-command": "5031",
      cookie: expect.stringContaining("personal"),
    });
    return new Response(
      Uint8Array.from(encodePacket({ cmd: 5031, status, payload: encode("Response", reply) })),
    );
  });
  const client = new LarkProtocolClient({
    credentials: {
      region: "feishu",
      cookies: { session: "personal" },
      savedAt: 0,
      deviceId: "device",
      appKey: "key",
      userId: "1",
      csrfToken: "csrf",
      webAppId: "1",
    },
    fetcher,
  });
  return { client, fetcher };
}

it("reads actual profile wire metadata and all accessible department paths via personal command5031", async () => {
  const { client } = fixture({
    chatter,
    profile: {
      fields: [
        department([
          { accessible: true, department_nodes: [node("Company"), node("Engineering")] },
          {
            accessible: true,
            department_nodes: [
              node("Company"),
              { department_name: { i18n_vals: { zh_cn: "Platform", en_us: "Other" } } },
            ],
          },
        ]),
      ],
    },
  });
  expect(await client.getUserProfile(id)).toEqual({
    ...chatter,
    departmentNames: ["Company / Engineering", "Company / Platform"],
    departmentError: null,
  });
});

it.each([
  {},
  {
    fields: [
      { ...department([{ accessible: true, department_nodes: [node("Hidden")] }]), visible: false },
    ],
  },
  {
    fields: [
      department([
        {
          accessible: false,
          department_nodes: [node("Secret")],
          no_access_description: { default_val: "No access" },
        },
      ]),
    ],
  },
  { fields: [department([{ department_nodes: [node("Unknown permission")] }])] },
  { fields: [department([])] },
  {
    fields: [
      { key: "department", visible: true, field_value_type: 100, str_field_val: "Not verified" },
    ],
  },
  {
    fields: [
      { key: "department", visible: true, field_value_type: 100, field_val: Buffer.from([255]) },
    ],
  },
])(
  "keeps unavailable departments explicit without leaking paths or inventing empty facts: %j",
  async (profile) => {
    const result = await fixture({ chatter, profile }).client.getUserProfile(id);
    expect(result).toMatchObject(chatter);
    expect(result.departmentNames).toBeUndefined();
    expect(result.departmentError).toEqual(expect.any(String));
  },
);

it.each([
  { chatter: { ...chatter, id: "2" } },
  { profile: {} },
  { chatter, permission: { can_not_find: true } },
])("rejects missing, unauthorized or identity-mismatched personal profiles: %j", async (reply) => {
  await expect(fixture(reply).client.getUserProfile(id)).rejects.toThrow();
});

it("rejects gateway failures and invalid identifiers without sending a bot/OpenAPI query", async () => {
  await expect(fixture({ chatter }, 403).client.getUserProfile(id)).rejects.toThrow();
  const { client, fetcher } = fixture({ chatter });
  await expect(client.getUserProfile("ou_bot")).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});
