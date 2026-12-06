import { describe, expect, it } from "vitest";
import {
  completeCloudDocumentAuthentication,
  DefaultCloudDocumentSourceReader,
  type CloudDocumentCommandRunner,
} from "./source.js";

const source = "https://bytedance.larkoffice.com/wiki/private";
const loginUrl = "https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=test";
const injectedIdentity = {
  LARKSUITE_CLI_USER_ACCESS_TOKEN: "expired-injected-token",
  LARKSUITE_CLI_APP_ID: "injected-app",
  LARKSUITE_CLI_BRAND: "lark",
  LARKSUITE_CLI_APP_SECRET: "injected-secret",
  LARKSUITE_CLI_TENANT_ACCESS_TOKEN: "injected-tenant-token",
  LARK_CLI_APP_ID: "legacy-app",
  LARK_CLI_APP_SECRET: "legacy-secret",
  FEISHU_BOT_APP_ID: "bot-app",
  FEISHU_BOT_APP_SECRET: "bot-secret",
};

function rejectExternalIdentity(env: NodeJS.ProcessEnv): void {
  if (Object.keys(injectedIdentity).some((key) => env[key])) {
    throw new Error(
      '"auth" is not supported: credentials are provided externally and do not support interactive management',
    );
  }
}

const environment = { ...injectedIdentity, HTTPS_PROXY: "http://127.0.0.1:8888" };

describe("cloud knowledge host authorization", () => {
  it("generates an authorization link despite inherited application identities", async () => {
    const runCommand: CloudDocumentCommandRunner = async (_file, args, options) => {
      if (args.includes("+fetch")) {
        throw new Error("The refresh token has expired. invalid_grant");
      }
      rejectExternalIdentity(options.env);
      expect(options.env.HTTPS_PROXY).toBe("http://127.0.0.1:8888");
      return {
        stdout: JSON.stringify({ verification_url: loginUrl, device_code: "pending" }),
        stderr: "",
      };
    };

    await expect(
      new DefaultCloudDocumentSourceReader(runCommand, environment).fetch({ source }),
    ).rejects.toMatchObject({
      issue: { loginUrl, completionToken: "pending" },
    });
  });

  it("completes the pending device flow despite inherited application identities", async () => {
    const runCommand: CloudDocumentCommandRunner = async (_file, _args, options) => {
      rejectExternalIdentity(options.env);
      return { stdout: JSON.stringify({ ok: true, login_status: "success" }), stderr: "" };
    };
    await expect(
      completeCloudDocumentAuthentication(
        {
          kind: "authentication_required",
          source,
          message: "需要授权",
          loginUrl,
          authCommand: null,
          completionToken: "pending",
        },
        runCommand,
        environment,
      ),
    ).resolves.toBeUndefined();
  });

  it("reads with the saved host session after authorization instead of an expired injected token", async () => {
    const runCommand: CloudDocumentCommandRunner = async (_file, args, options) => {
      expect(args).toEqual([
        "docs",
        "+fetch",
        "--doc",
        source,
        "--doc-format",
        "markdown",
        "--as",
        "user",
      ]);
      rejectExternalIdentity(options.env);
      expect(options.env.BYTEDCLI_NO_AUTO_UPGRADE).toBe("1");
      expect(options.env.HTTPS_PROXY).toBe("http://127.0.0.1:8888");
      return {
        stdout: JSON.stringify({ status: "success", data: { markdown: "# Cached document" } }),
        stderr: "",
      };
    };
    await expect(
      new DefaultCloudDocumentSourceReader(runCommand, environment).fetch({ source }),
    ).resolves.toMatchObject({
      content: "# Cached document",
    });
  });

  it("keeps non-Lark internal URLs on the existing authenticated bytedcli reader", async () => {
    const url = "https://cloud.bytedance.net/docs/product/example";
    const runCommand: CloudDocumentCommandRunner = async (file, args, options) => {
      expect(file).toBe("bytedcli");
      expect(args).toEqual(["--json", "insearch", "get", url]);
      expect(options.env.LARKSUITE_CLI_USER_ACCESS_TOKEN).toBe(
        injectedIdentity.LARKSUITE_CLI_USER_ACCESS_TOKEN,
      );
      return { stdout: JSON.stringify({ data: { markdown: "# Internal" } }), stderr: "" };
    };
    await expect(
      new DefaultCloudDocumentSourceReader(runCommand, environment).fetch({ source: url }),
    ).resolves.toMatchObject({
      content: "# Internal",
    });
  });
});
