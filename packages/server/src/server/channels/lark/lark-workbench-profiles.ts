import type { LarkWorkbenchProfile } from "@getpaseo/protocol/channel/lark/workbench-types";
import type { LarkChatterInfo } from "./user-session/protocol/proto.js";
import type { LarkUserIdentityService } from "./user-session/service.js";
import { LarkUserError, safePersonalError } from "./user-session/errors.js";
import {
  LarkWorkbenchStore,
  mergeWorkbenchProfileBasics,
  type StoredWorkbenchProfile,
} from "./lark-workbench-store.js";

export class LarkWorkbenchProfiles {
  private readonly pending = new Map<string, Promise<LarkWorkbenchProfile>>();
  private readonly detailPending = new Map<string, Promise<LarkWorkbenchProfile>>();
  constructor(
    private readonly store: LarkWorkbenchStore,
    private readonly identity: LarkUserIdentityService,
  ) {}

  cached(accountId: string, version: number, userId: string) {
    const entry = this.store.profile(accountId, version, userId);
    return entry && entry.expires > Date.now() ? entry.profile : undefined;
  }

  cachedChatterType(accountId: string, version: number, userId: string) {
    const entry = this.store.profile(accountId, version, userId);
    return entry && entry.expires > Date.now() ? entry.chatterType : undefined;
  }

  async seed(accountId: string, version: number, users: LarkChatterInfo[]) {
    const entries = users
      .filter((user) => !this.cached(accountId, version, user.id))
      .map((user) => ({
        accountVersion: version,
        expires: Date.now() + (user.name ? 300000 : 30000),
        profile: this.preview(accountId, version, this.fromUser(accountId, user)),
        chatterType: user.type,
      }));
    if (entries.length)
      await this.store.saveProfiles(entries, () =>
        this.identity.runtime.requireConnection(accountId, version),
      );
  }

  private fromUser(accountId: string, user: LarkChatterInfo): LarkWorkbenchProfile {
    return {
      accountId,
      userId: user.id,
      name: user.name || "",
      ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
      ...(user.email ? { email: user.email } : {}),
      departmentError: "部门资料尚未读取。",
      error: user.name ? null : "个人资料未返回姓名，请重试。",
    };
  }

  private preview(accountId: string, version: number, profile: LarkWorkbenchProfile) {
    const previous = this.store.profile(accountId, version, profile.userId);
    const merged = mergeWorkbenchProfileBasics(previous?.profile, profile);
    return previous?.detailExpires === undefined
      ? merged
      : {
          ...merged,
          departmentNames: previous.profile.departmentNames,
          departmentError: previous.profile.departmentError,
        };
  }

  private async persist(accountId: string, version: number, entries: StoredWorkbenchProfile[]) {
    let profiles = entries.map((entry) => entry.profile);
    try {
      await this.store.saveProfiles(entries, () =>
        this.identity.runtime.requireConnection(accountId, version),
      );
    } catch {
      profiles = profiles.map((profile) => ({
        ...profile,
        error: [profile.error, "资料缓存保存失败，请重试。"].filter(Boolean).join(" "),
      }));
    }
    // Persistence is optional, but a disconnected or replaced identity is not.
    this.identity.runtime.requireConnection(accountId, version);
    return profiles;
  }

  async detail(accountId: string, userId: string): Promise<LarkWorkbenchProfile> {
    try {
      const { account } = this.identity.runtime.requireConnection(accountId);
      const key = JSON.stringify([accountId, account.version, userId]);
      const entry = this.store.profile(accountId, account.version, userId);
      if (
        entry?.detailExpires &&
        entry.detailExpires > Date.now() &&
        !entry.profile.error &&
        !entry.profile.departmentError
      )
        return entry.profile;
      let operation = this.detailPending.get(key);
      if (!operation) {
        operation = this.fetchDetail(accountId, account.version, userId);
        this.detailPending.set(key, operation);
        void operation.finally(() => this.detailPending.delete(key)).catch(() => undefined);
      }
      const result = await operation;
      this.identity.runtime.requireConnection(accountId, account.version);
      return result;
    } catch (error) {
      return {
        accountId,
        userId,
        name: "",
        error: safePersonalError(error),
        departmentError: safePersonalError(error),
      };
    }
  }

  private async fetchDetail(
    accountId: string,
    version: number,
    userId: string,
  ): Promise<LarkWorkbenchProfile> {
    const base = (await this.resolve(accountId, [userId], true))[0]!;
    const { client } = this.identity.runtime.requireConnection(accountId, version);
    let profile: LarkWorkbenchProfile;
    let chatterType: number | undefined;
    try {
      if (!client.getUserProfile) throw new LarkUserError("当前个人连接不支持部门资料读取。");
      const user = await client.getUserProfile(userId);
      this.identity.runtime.requireConnection(accountId, version);
      if (user.id !== userId) throw new LarkUserError("个人资料用户身份不匹配，请重试。");
      chatterType = user.type;
      const name = user.name || base.name;
      profile = {
        ...base,
        ...this.fromUser(accountId, user),
        name,
        avatarUrl: user.avatarUrl || base.avatarUrl,
        email: user.email || base.email,
        error: name ? null : "个人资料未返回姓名，请重试。",
        departmentNames: user.departmentNames?.length ? user.departmentNames : undefined,
        departmentError:
          user.departmentError ??
          (user.departmentNames?.length ? null : "个人协议未返回可确认的部门资料。"),
      };
    } catch (error) {
      this.identity.runtime.requireConnection(accountId, version);
      profile = { ...base, departmentNames: undefined, departmentError: safePersonalError(error) };
    }
    const saved = await this.persist(accountId, version, [
      {
        profile,
        accountVersion: version,
        chatterType,
        expires: Date.now() + (profile.error ? 30000 : 300000),
        detailExpires: Date.now() + (profile.error || profile.departmentError ? 30000 : 300000),
      },
    ]);
    return saved[0]!;
  }

  async resolve(
    accountId: string,
    userIds: string[],
    retryFailures = false,
  ): Promise<LarkWorkbenchProfile[]> {
    const ids = [...new Set(userIds.filter(Boolean))];
    if (!ids.length) return [];
    try {
      const { account, client } = this.identity.runtime.requireConnection(accountId);
      const key = (id: string) => JSON.stringify([accountId, account.version, id]);
      const missing = ids
        .filter((id) => {
          const cached = this.cached(accountId, account.version, id);
          return (!cached || (retryFailures && cached.error)) && !this.pending.has(key(id));
        })
        .slice(0, 100);
      if (missing.length) {
        const operation = this.fetch(accountId, account.version, missing, client);
        for (const id of missing) {
          const task = operation.then((profiles) => profiles.find((p) => p.userId === id)!);
          this.pending.set(key(id), task);
        }
        void operation
          .finally(() => {
            for (const id of missing) this.pending.delete(key(id));
          })
          .catch(() => undefined);
      }
      const profiles = await Promise.all(
        ids.map(async (id) => {
          const task = this.pending.get(key(id));
          return task
            ? task
            : (this.cached(accountId, account.version, id) ?? {
                accountId,
                userId: id,
                name: "",
                error: "本次资料批量读取已达100人上限，请重试或点击查看。",
              });
        }),
      );
      this.identity.runtime.requireConnection(accountId, account.version);
      return profiles;
    } catch (error) {
      return ids.map((userId) => ({
        accountId,
        userId,
        name: "",
        error: safePersonalError(error),
      }));
    }
  }

  private async fetch(
    accountId: string,
    version: number,
    ids: string[],
    client: import("./user-session/protocol/client.js").LarkProtocolClientLike,
  ) {
    let profiles: LarkWorkbenchProfile[];
    const chatterTypes = new Map<string, number | undefined>();
    try {
      if (!client.resolveUsers) throw new LarkUserError("当前个人连接不支持个人资料读取。");
      const users = await client.resolveUsers(ids);
      for (const user of users) chatterTypes.set(user.id, user.type);
      this.identity.runtime.requireConnection(accountId, version);
      profiles = ids.map((id) => {
        const user = users.find((u) => u.id === id);
        return this.preview(
          accountId,
          version,
          user
            ? this.fromUser(accountId, user)
            : { accountId, userId: id, name: "", error: "未返回该用户资料，可能无权限，请重试。" },
        );
      });
    } catch (error) {
      this.identity.runtime.requireConnection(accountId, version);
      profiles = ids.map((userId) => ({
        ...this.store.profile(accountId, version, userId)?.profile,
        accountId,
        userId,
        name: this.store.profile(accountId, version, userId)?.profile.name ?? "",
        error: safePersonalError(error),
      }));
    }
    const entries: StoredWorkbenchProfile[] = profiles.map((profile) => ({
      profile,
      accountVersion: version,
      chatterType: chatterTypes.get(profile.userId),
      expires: Date.now() + (profile.error ? 30000 : 300000),
    }));
    return this.persist(accountId, version, entries);
  }
}
