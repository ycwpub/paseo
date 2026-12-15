import * as lark from "@larksuiteoapi/node-sdk";
import type { StoredLarkChannelBot, StoredLarkChannelConfig } from "./lark-channel-store.js";
import {
  LarkHistoryAuthorizationError,
  type LarkHistoryTransport,
} from "./lark-invocation-history.js";
import { createLarkSdkLogger, safeLarkTransportError } from "./lark-sdk-logger.js";
import { createLarkSdkHttp } from "./lark-sdk-http.js";
import { describeLarkApiError, larkApiResultError } from "./lark-api-request.js";
import { LarkUserOAuthStore, type StoredLarkUserOAuthCredential } from "./lark-user-oauth-store.js";

const ACCESS_TOKEN_REFRESH_WINDOW_MS = 5 * 60 * 1000;

interface MessageListResult {
  code?: number;
  msg?: string;
  data?: { items?: unknown[]; has_more?: boolean; page_token?: string };
}

function createClient(config: StoredLarkChannelConfig): lark.Client {
  if (!config.appId || !config.appSecret) throw new Error("Lark bot credentials unavailable");
  return new lark.Client({
    appId: config.appId,
    appSecret: config.appSecret,
    appType: lark.AppType.SelfBuild,
    domain: config.domain === "lark" ? lark.Domain.Lark : lark.Domain.Feishu,
    // SDK diagnostics may contain authorization headers and message content.
    logger: createLarkSdkLogger(),
    httpInstance: createLarkSdkHttp({
      request: (options) => lark.defaultHttpInstance.request({ ...options, timeout: 15_000 }),
    }),
  });
}

function userReadError(error: unknown): Error {
  if (error instanceof LarkHistoryAuthorizationError) return error;
  const described = describeLarkApiError(error);
  if (
    described.httpStatus === 401 ||
    [99991663, 99991668, 99991672].includes(described.code ?? 0) ||
    /(?:invalid|expired|revoked).*(?:token|grant)|(?:token|grant).*(?:invalid|expired|revoked)|unauthorized/iu.test(
      described.message,
    )
  ) {
    return new LarkHistoryAuthorizationError("history_user_authorization_required");
  }
  if (
    described.httpStatus === 403 ||
    described.code === 99991679 ||
    /permission|denied|forbidden|no user authority|missing scope/iu.test(described.message)
  ) {
    return new LarkHistoryAuthorizationError("history_user_access_denied");
  }
  return safeLarkTransportError(error);
}

function requireReadableCredential(
  credential: StoredLarkUserOAuthCredential | null,
  historyUserOpenId: string,
): asserts credential is StoredLarkUserOAuthCredential {
  if (!credential) {
    throw new LarkHistoryAuthorizationError("history_user_authorization_required");
  }
  if (credential.openId !== historyUserOpenId) {
    throw new LarkHistoryAuthorizationError("history_user_identity_changed");
  }
  const now = Date.now();
  if (
    !credential.scope?.split(/\s+/u).includes("im:message:readonly") ||
    !(Date.parse(credential.expiresAt) > now + ACCESS_TOKEN_REFRESH_WINDOW_MS) ||
    (credential.refreshTokenExpiresAt !== null &&
      !(Date.parse(credential.refreshTokenExpiresAt) > now))
  ) {
    throw new LarkHistoryAuthorizationError("history_user_authorization_required");
  }
}

/** Read only: the daemon owns refresh and all OAuth credential writes. */
export async function resolveLarkHistoryUserAccessToken(
  paseoHome: string,
  history: StoredLarkChannelBot,
  historyUserOpenId: string,
): Promise<string> {
  try {
    const appId = history.config.appId!;
    const store = await LarkUserOAuthStore.open({ paseoHome });
    const credential = store.get(appId);
    requireReadableCredential(credential, historyUserOpenId);
    const token = credential.userAccessToken;
    let userOpenId: string | null;
    try {
      const result = await createClient(history.config).authen.v1.userInfo.get(
        {},
        lark.withUserAccessToken(token),
      );
      const error = larkApiResultError(result);
      if (error) throw error;
      userOpenId = result.data?.open_id ?? null;
    } catch (error) {
      throw userReadError(error);
    }
    const current = (await LarkUserOAuthStore.open({ paseoHome })).get(appId);
    if (!current) throw new LarkHistoryAuthorizationError("history_user_authorization_required");
    if (
      userOpenId !== historyUserOpenId ||
      (["openId", "authorizedAt", "updatedAt", "userAccessToken", "refreshToken"] as const).some(
        (field) => current[field] !== credential[field],
      )
    ) {
      throw new LarkHistoryAuthorizationError("history_user_identity_changed");
    }
    requireReadableCredential(current, historyUserOpenId);
    return token;
  } catch (error) {
    if (error instanceof LarkHistoryAuthorizationError) throw error;
    // oxlint-disable-next-line preserve-caught-error -- Raw store/SDK causes may contain credentials.
    throw new LarkHistoryAuthorizationError("history_user_authorization_unavailable");
  }
}

export function createLarkHistoryTransport(
  config: StoredLarkChannelConfig,
  userAccessToken?: string,
): LarkHistoryTransport {
  if (userAccessToken !== undefined && !userAccessToken?.trim()) {
    throw new Error("Lark user access token is required");
  }
  const client = createClient(config);
  const requestOptions =
    userAccessToken === undefined ? undefined : lark.withUserAccessToken(userAccessToken);
  const readError = (error: unknown) =>
    userAccessToken === undefined ? safeLarkTransportError(error) : userReadError(error);
  async function get(
    url: string,
    params: Record<string, string | number>,
  ): Promise<MessageListResult> {
    try {
      const result = await client.request<MessageListResult>(
        {
          method: "GET",
          url,
          params,
          timeout: 15_000,
          maxContentLength: 1024 * 1024,
        },
        requestOptions,
      );
      const error = larkApiResultError(result);
      if (error) throw error;
      if (result.code !== 0) throw new Error("Lark history API read failed");
      return result;
    } catch (error) {
      throw readError(error);
    }
  }
  return {
    async list(input) {
      const result = await get("/open-apis/im/v1/messages", {
        container_id_type: input.threadId ? "thread" : "chat",
        container_id: input.threadId ?? input.chatId,
        page_size: Math.min(input.limit, 50),
        sort_type: "ByCreateTimeDesc",
        with_sender_name: "true",
        ...(input.beforeTime !== null ? { end_time: Math.ceil(input.beforeTime / 1000) } : {}),
        ...(input.startTime !== undefined
          ? { start_time: Math.floor(input.startTime / 1000) }
          : {}),
        ...(input.token ? { page_token: input.token } : {}),
      });
      return {
        items: result.data?.items ?? [],
        nextToken: result.data?.has_more ? (result.data.page_token ?? null) : null,
      };
    },
    async get(messageId, userCardContent) {
      const result = await get(
        `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`,
        userCardContent ? { card_msg_content_type: "user_card_content" } : {},
      );
      return result.data?.items?.[0] ?? null;
    },
    async resource(messageId, key, type) {
      try {
        const result = await client.im.v1.messageResource.get(
          {
            path: { message_id: messageId, file_key: key },
            params: { type },
          },
          requestOptions,
        );
        return result.getReadableStream();
      } catch (error) {
        throw readError(error);
      }
    },
  };
}
