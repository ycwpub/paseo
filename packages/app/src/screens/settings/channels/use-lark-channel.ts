import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  LarkBotApplication,
  LarkChannelStatus,
  LarkDirectoryChat,
  LarkDirectoryGroupUserScanRange,
  LarkDirectoryPrivateUserScanRange,
  LarkDirectoryRecentGroupUser,
  LarkDirectoryRecentPrivateUser,
  LarkDirectoryUser,
} from "@getpaseo/protocol/messages";
import type { ConfigureLarkChannelOptions } from "@getpaseo/client";
import { larkChannelQueryKey } from "@/data/lark-channel";
import { useReplicaQuery } from "@/data/query";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

export interface UseLarkChannelResult {
  status: LarkChannelStatus | null;
  isLoading: boolean;
  isConnected: boolean;
  error: Error | null;
  configure: (input: ConfigureLarkChannelOptions) => Promise<LarkChannelStatus>;
  deleteBot: (botId: string) => Promise<LarkChannelStatus>;
  testConnection: (botId?: string | null) => Promise<LarkChannelStatus>;
  setEnabled: (enabled: boolean, botId?: string | null) => Promise<LarkChannelStatus>;
  approvePairing: (code: string, botId?: string | null) => Promise<LarkChannelStatus>;
  rejectPairing: (code: string, botId?: string | null) => Promise<LarkChannelStatus>;
  revokeUser: (userId: string, botId?: string | null) => Promise<LarkChannelStatus>;
  resolveDirectoryUsers: (appId: string, emails: string[]) => Promise<LarkDirectoryUser[]>;
  resolveDirectoryUser: (appId: string, openId: string) => Promise<LarkDirectoryUser>;
  resolveDirectoryChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
  scanDirectoryPrivateUsers: (
    appId: string,
    range: LarkDirectoryPrivateUserScanRange,
  ) => Promise<LarkDirectoryRecentPrivateUser[]>;
  scanDirectoryGroupUsers: (
    appId: string,
    chatId: string,
    range: LarkDirectoryGroupUserScanRange,
  ) => Promise<{
    users: LarkDirectoryUser[];
    candidates: LarkDirectoryRecentGroupUser[];
    scannedMessageCount: number;
  }>;
  addDirectoryPrivateUser: (user: LarkDirectoryRecentPrivateUser) => Promise<LarkDirectoryUser>;
  clearDirectoryFirstMessages: (appId: string) => Promise<number>;
  createDirectoryUser: (input: {
    appId: string;
    openId: string;
    displayName: string | null;
    email: string | null;
  }) => Promise<LarkDirectoryUser>;
  deleteDirectoryUsers: (appId: string, openIds: string[]) => Promise<string[]>;
  updateDirectoryUser: (input: {
    appId: string;
    openId: string;
    displayName: string | null;
    email: string | null;
  }) => Promise<LarkDirectoryUser>;
  application: LarkBotApplication | null;
  applyBot: (name?: string) => Promise<LarkBotApplication>;
  refreshApplication: () => Promise<LarkBotApplication | null>;
  clearApplication: () => void;
  isApplying: boolean;
  isMutating: boolean;
  mutationError: Error | null;
}

function requireStatus(status: LarkChannelStatus | null, fallback: string): LarkChannelStatus {
  if (!status) {
    throw new Error(fallback);
  }
  return status;
}

export interface UseLarkChannelOptions {
  enabled?: boolean;
}

export function useLarkChannel(
  serverId: string,
  options: UseLarkChannelOptions = {},
): UseLarkChannelResult {
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => larkChannelQueryKey(serverId), [serverId]);
  const queryEnabled = Boolean((options.enabled ?? true) && client && isConnected);
  const lastRefreshKeyRef = useRef<string | null>(null);
  const [application, setApplication] = useState<LarkBotApplication | null>(null);
  const [isApplying, setIsApplying] = useState(false);

  const query = useReplicaQuery({
    queryKey,
    pushEvent: "channel.lark.status_changed",
    enabled: queryEnabled,
    queryFn: async () => {
      if (!client) {
        throw new Error("Host is disconnected");
      }
      const result = await client.getLarkChannelStatus();
      if (result.error) {
        throw new Error(result.error);
      }
      return requireStatus(result.status, "Lark channel status is unavailable");
    },
  });

  useEffect(() => {
    if (!queryEnabled) {
      lastRefreshKeyRef.current = null;
      return;
    }
    const refreshKey = `${serverId}:lark-channel`;
    if (lastRefreshKeyRef.current === refreshKey) {
      return;
    }
    lastRefreshKeyRef.current = refreshKey;
    void query.refetch();
  }, [query, queryEnabled, serverId]);

  const applyStatus = useCallback(
    (status: LarkChannelStatus) => {
      queryClient.setQueryData(queryKey, status);
      return status;
    },
    [queryClient, queryKey],
  );

  const mutation = useMutation({
    mutationFn: async (operation: () => Promise<LarkChannelStatus>) => operation(),
    onSuccess: applyStatus,
  });

  const run = useCallback(
    async (
      operation: () => Promise<{ status: LarkChannelStatus | null; error: string | null }>,
    ) => {
      return mutation.mutateAsync(async () => {
        const result = await operation();
        if (result.error) {
          throw new Error(result.error);
        }
        return requireStatus(result.status, "Lark channel status is unavailable");
      });
    },
    [mutation],
  );

  const configure = useCallback(
    (input: ConfigureLarkChannelOptions) => {
      if (!client) {
        return Promise.reject(new Error("Host is disconnected"));
      }
      return run(() => client.configureLarkChannel(input));
    },
    [client, run],
  );

  const deleteBot = useCallback(
    (botId: string) => {
      if (!client) {
        return Promise.reject(new Error("Host is disconnected"));
      }
      return run(() => client.deleteLarkChannelBot({ botId }));
    },
    [client, run],
  );

  const testConnection = useCallback(
    (botId?: string | null) => {
      if (!client) {
        return Promise.reject(new Error("Host is disconnected"));
      }
      return run(() => client.testLarkChannel({ botId: botId ?? undefined }));
    },
    [client, run],
  );

  const setEnabled = useCallback(
    (enabled: boolean, botId?: string | null) => {
      if (!client) {
        return Promise.reject(new Error("Host is disconnected"));
      }
      return run(() => client.setLarkChannelEnabled({ enabled, botId: botId ?? undefined }));
    },
    [client, run],
  );

  const approvePairing = useCallback(
    (code: string, botId?: string | null) => {
      if (!client) {
        return Promise.reject(new Error("Host is disconnected"));
      }
      return run(() => client.approveLarkPairing({ code, botId: botId ?? undefined }));
    },
    [client, run],
  );

  const rejectPairing = useCallback(
    (code: string, botId?: string | null) => {
      if (!client) {
        return Promise.reject(new Error("Host is disconnected"));
      }
      return run(() => client.rejectLarkPairing({ code, botId: botId ?? undefined }));
    },
    [client, run],
  );

  const revokeUser = useCallback(
    (userId: string, botId?: string | null) => {
      if (!client) {
        return Promise.reject(new Error("Host is disconnected"));
      }
      return run(() => client.revokeLarkUser({ userId, botId: botId ?? undefined }));
    },
    [client, run],
  );

  const resolveDirectoryUsers = useCallback(
    async (appId: string, emails: string[]) => {
      if (!client) {
        throw new Error("Host is disconnected");
      }
      const result = await client.resolveLarkDirectoryUsers({ appId, emails });
      if (result.error) {
        throw new Error(result.error);
      }
      if (result.status) {
        applyStatus(result.status);
      }
      return result.users;
    },
    [applyStatus, client],
  );

  const resolveDirectoryUser = useCallback(
    async (appId: string, openId: string) => {
      if (!client) {
        throw new Error("Host is disconnected");
      }
      const result = await client.resolveLarkDirectoryUser({ appId, openId });
      if (result.error) {
        throw new Error(result.error);
      }
      if (result.status) {
        applyStatus(result.status);
      }
      if (!result.user) {
        throw new Error("未找到飞书联系人");
      }
      return result.user;
    },
    [applyStatus, client],
  );

  const resolveDirectoryChats = useCallback(
    async (appId: string, chatQuery: string) => {
      if (!client) {
        throw new Error("Host is disconnected");
      }
      const result = await client.resolveLarkDirectoryChats({ appId, query: chatQuery });
      if (result.error) {
        throw new Error(result.error);
      }
      if (result.status) {
        applyStatus(result.status);
      }
      return result.chats;
    },
    [applyStatus, client],
  );

  const updateDirectoryUser = useCallback(
    async (input: {
      appId: string;
      openId: string;
      displayName: string | null;
      email: string | null;
    }) => {
      if (!client) {
        throw new Error("Host is disconnected");
      }
      const result = await client.updateLarkDirectoryUser(input);
      if (result.error) {
        throw new Error(result.error);
      }
      if (result.status) {
        applyStatus(result.status);
      }
      if (!result.user) {
        throw new Error("飞书联系人不存在");
      }
      return result.user;
    },
    [applyStatus, client],
  );

  const createDirectoryUser = useCallback(
    async (input: {
      appId: string;
      openId: string;
      displayName: string | null;
      email: string | null;
    }) => {
      if (!client) {
        throw new Error("Host is disconnected");
      }
      const result = await client.createLarkDirectoryUser(input);
      if (result.error) {
        throw new Error(result.error);
      }
      if (result.status) {
        applyStatus(result.status);
      }
      if (!result.user) {
        throw new Error("未能创建飞书联系人");
      }
      return result.user;
    },
    [applyStatus, client],
  );

  const deleteDirectoryUsers = useCallback(
    async (appId: string, openIds: string[]) => {
      if (!client) {
        throw new Error("Host is disconnected");
      }
      const result = await client.deleteLarkDirectoryUsers({ appId, openIds });
      if (result.error) {
        throw new Error(result.error);
      }
      if (result.status) {
        applyStatus(result.status);
      }
      return result.deletedOpenIds;
    },
    [applyStatus, client],
  );

  const scanDirectoryPrivateUsers = useCallback(
    async (appId: string, range: LarkDirectoryPrivateUserScanRange) => {
      if (!client) {
        throw new Error("Host is disconnected");
      }
      const result = await client.scanLarkDirectoryPrivateUsers({ appId, ...range });
      if (result.error) {
        throw new Error(result.error);
      }
      return result.users;
    },
    [client],
  );

  const scanDirectoryGroupUsers = useCallback(
    async (appId: string, chatId: string, range: LarkDirectoryGroupUserScanRange) => {
      if (!client) {
        throw new Error("Host is disconnected");
      }
      const result = await client.scanLarkDirectoryGroupUsers({
        appId,
        chatId,
        ...range,
      });
      if (result.error) {
        throw new Error(result.error);
      }
      if (result.status) {
        applyStatus(result.status);
      }
      return {
        users: result.users,
        candidates: result.candidates ?? [],
        scannedMessageCount: result.scannedMessageCount,
      };
    },
    [applyStatus, client],
  );

  const addDirectoryPrivateUser = useCallback(
    async (candidate: LarkDirectoryRecentPrivateUser) => {
      if (!client) {
        throw new Error("Host is disconnected");
      }
      const result = await client.addLarkDirectoryPrivateUser({
        appId: candidate.appId,
        openId: candidate.openId,
        displayName: candidate.displayName,
        firstMessageContent: candidate.firstMessageContent,
        firstMessageAt: candidate.firstMessageAt,
      });
      if (result.error) {
        throw new Error(result.error);
      }
      if (result.status) {
        applyStatus(result.status);
      }
      if (!result.user) {
        throw new Error("未能将飞书用户加入通讯录");
      }
      return result.user;
    },
    [applyStatus, client],
  );

  const clearDirectoryFirstMessages = useCallback(
    async (appId: string) => {
      if (!client) {
        throw new Error("Host is disconnected");
      }
      const result = await client.clearLarkDirectoryFirstMessages({ appId });
      if (result.error) {
        throw new Error(result.error);
      }
      if (result.status) {
        applyStatus(result.status);
      }
      return result.clearedCount;
    },
    [applyStatus, client],
  );

  const applyBot = useCallback(
    async (name?: string) => {
      if (!client) {
        throw new Error("Host is disconnected");
      }
      setIsApplying(true);
      try {
        const result = await client.applyLarkBot({ name: name?.trim() || undefined });
        if (result.error) throw new Error(result.error);
        if (!result.application) throw new Error("飞书机器人申请任务未创建");
        setApplication(result.application);
        return result.application;
      } finally {
        setIsApplying(false);
      }
    },
    [client],
  );

  const refreshApplication = useCallback(async () => {
    if (!client || !application) return application;
    const result = await client.getLarkBotApplication({ applicationId: application.id });
    if (result.error) throw new Error(result.error);
    setApplication(result.application);
    return result.application;
  }, [application, client]);

  const clearApplication = useCallback(() => setApplication(null), []);

  return {
    status: query.data ?? null,
    isLoading: query.isLoading && !query.error,
    isConnected,
    error: query.error,
    configure,
    deleteBot,
    testConnection,
    setEnabled,
    approvePairing,
    rejectPairing,
    revokeUser,
    resolveDirectoryUser,
    resolveDirectoryUsers,
    resolveDirectoryChats,
    scanDirectoryPrivateUsers,
    scanDirectoryGroupUsers,
    addDirectoryPrivateUser,
    clearDirectoryFirstMessages,
    createDirectoryUser,
    deleteDirectoryUsers,
    updateDirectoryUser,
    application,
    applyBot,
    refreshApplication,
    clearApplication,
    isApplying,
    isMutating: mutation.isPending,
    mutationError: mutation.error,
  };
}
