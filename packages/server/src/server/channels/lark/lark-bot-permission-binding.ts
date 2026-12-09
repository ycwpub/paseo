import { createHash } from "node:crypto";

export interface LarkBotPermissionBinding {
  botId: string;
  credentialFingerprint: string;
}

/** Include the revision to detect changes even if credentials are later restored. */
export function larkBotCredentialFingerprint(config: {
  appId: string | null;
  appSecret: string | null;
  domain: "feishu" | "lark";
  credentialRevision?: string;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        config.appId,
        config.appSecret,
        config.domain,
        config.credentialRevision ?? null,
      ]),
    )
    .digest("hex");
}
