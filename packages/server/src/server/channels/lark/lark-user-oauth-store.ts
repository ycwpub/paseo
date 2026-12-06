import path from "node:path";
import { z } from "zod";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../../private-files.js";
import { StoreOperations, readOptionalFile } from "../async-storage.js";

const LARK_USER_OAUTH_STORE_VERSION = 1;

const StoredLarkUserOAuthCredentialSchema = z.object({
  appId: z.string().min(1),
  userAccessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  expiresAt: z.string(),
  refreshTokenExpiresAt: z.string().nullable(),
  scope: z.string().nullable(),
  openId: z.string().nullable(),
  email: z.string().nullable(),
  displayName: z.string().nullable(),
  authorizedAt: z.string(),
  updatedAt: z.string(),
});

const StoredLarkPendingAuthorizationSchema = z.object({
  state: z.string().min(1),
  appId: z.string().min(1),
  redirectUri: z.string().url(),
  expiresAt: z.number().int().positive(),
});

const StoredLarkAuthorizationCallbackSchema = z.object({
  state: z.string().min(1),
  code: z.string().nullable(),
  error: z.string().nullable(),
  expiresAt: z.number().int().positive(),
});

const LarkUserOAuthStorePayloadSchema = z.object({
  version: z.literal(LARK_USER_OAUTH_STORE_VERSION),
  credentials: z.array(StoredLarkUserOAuthCredentialSchema),
  pendingAuthorizations: z.array(StoredLarkPendingAuthorizationSchema).default([]),
  authorizationCallbacks: z.array(StoredLarkAuthorizationCallbackSchema).default([]),
});

export type StoredLarkUserOAuthCredential = z.infer<typeof StoredLarkUserOAuthCredentialSchema>;
export type StoredLarkPendingAuthorization = z.infer<typeof StoredLarkPendingAuthorizationSchema>;
export type StoredLarkAuthorizationCallback = z.infer<typeof StoredLarkAuthorizationCallbackSchema>;

export class LarkUserOAuthStore {
  async initialize(): Promise<void> {
    return await this.operations.run(async () => {
      if (!this.loaded) await this.load();
    });
  }

  private readonly operations = new StoreOperations();
  private loaded = false;
  private readonly filePath: string;
  private credentials = new Map<string, StoredLarkUserOAuthCredential>();
  private pendingAuthorizations = new Map<string, StoredLarkPendingAuthorization>();
  private authorizationCallbacks = new Map<string, StoredLarkAuthorizationCallback>();

  constructor(options: { paseoHome: string }) {
    this.filePath = path.join(options.paseoHome, "channels", "lark-user-oauth.json");
  }

  static async open(options: { paseoHome: string }): Promise<LarkUserOAuthStore> {
    const store = new LarkUserOAuthStore(options);
    await store.initialize();
    return store;
  }

  get(appId: string): StoredLarkUserOAuthCredential | null {
    this.ensureLoaded();
    return this.credentials.get(appId.trim()) ?? null;
  }

  async set(credential: StoredLarkUserOAuthCredential): Promise<void> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const credentials = new Map(this.credentials);
      const pendingAuthorizations = new Map(this.pendingAuthorizations);
      const authorizationCallbacks = new Map(this.authorizationCallbacks);
      try {
        const parsed = StoredLarkUserOAuthCredentialSchema.parse(credential);
        this.credentials.set(parsed.appId, parsed);
        await this.persist();
      } catch (error) {
        this.credentials = credentials;
        this.pendingAuthorizations = pendingAuthorizations;
        this.authorizationCallbacks = authorizationCallbacks;
        throw error;
      }
    });
  }

  async delete(appId: string): Promise<void> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const credentials = new Map(this.credentials);
      const pendingAuthorizations = new Map(this.pendingAuthorizations);
      const authorizationCallbacks = new Map(this.authorizationCallbacks);
      try {
        if (!this.credentials.delete(appId.trim())) return;
        await this.persist();
      } catch (error) {
        this.credentials = credentials;
        this.pendingAuthorizations = pendingAuthorizations;
        this.authorizationCallbacks = authorizationCallbacks;
        throw error;
      }
    });
  }

  listPendingAuthorizations(): StoredLarkPendingAuthorization[] {
    this.ensureLoaded();
    return [...this.pendingAuthorizations.values()];
  }

  async setPendingAuthorization(authorization: StoredLarkPendingAuthorization): Promise<void> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const credentials = new Map(this.credentials);
      const pendingAuthorizations = new Map(this.pendingAuthorizations);
      const authorizationCallbacks = new Map(this.authorizationCallbacks);
      try {
        const parsed = StoredLarkPendingAuthorizationSchema.parse(authorization);
        this.pendingAuthorizations.set(parsed.state, parsed);
        await this.persist();
      } catch (error) {
        this.credentials = credentials;
        this.pendingAuthorizations = pendingAuthorizations;
        this.authorizationCallbacks = authorizationCallbacks;
        throw error;
      }
    });
  }

  async deletePendingAuthorization(state: string): Promise<void> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const credentials = new Map(this.credentials);
      const pendingAuthorizations = new Map(this.pendingAuthorizations);
      const authorizationCallbacks = new Map(this.authorizationCallbacks);
      try {
        if (!this.pendingAuthorizations.delete(state.trim())) return;
        await this.persist();
      } catch (error) {
        this.credentials = credentials;
        this.pendingAuthorizations = pendingAuthorizations;
        this.authorizationCallbacks = authorizationCallbacks;
        throw error;
      }
    });
  }

  async deletePendingAuthorizationsForApp(appId: string): Promise<void> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const credentials = new Map(this.credentials);
      const pendingAuthorizations = new Map(this.pendingAuthorizations);
      const authorizationCallbacks = new Map(this.authorizationCallbacks);
      try {
        const normalizedAppId = appId.trim();
        let changed = false;
        for (const [state, authorization] of this.pendingAuthorizations) {
          if (authorization.appId !== normalizedAppId) continue;
          this.pendingAuthorizations.delete(state);
          changed = true;
        }
        if (changed) await this.persist();
      } catch (error) {
        this.credentials = credentials;
        this.pendingAuthorizations = pendingAuthorizations;
        this.authorizationCallbacks = authorizationCallbacks;
        throw error;
      }
    });
  }

  async setAuthorizationCallback(callback: StoredLarkAuthorizationCallback): Promise<void> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const credentials = new Map(this.credentials);
      const pendingAuthorizations = new Map(this.pendingAuthorizations);
      const authorizationCallbacks = new Map(this.authorizationCallbacks);
      try {
        const parsed = StoredLarkAuthorizationCallbackSchema.parse(callback);
        this.authorizationCallbacks.set(parsed.state, parsed);
        await this.persist();
      } catch (error) {
        this.credentials = credentials;
        this.pendingAuthorizations = pendingAuthorizations;
        this.authorizationCallbacks = authorizationCallbacks;
        throw error;
      }
    });
  }

  async consumeAuthorizationCallback(
    state: string,
  ): Promise<StoredLarkAuthorizationCallback | null> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const credentials = new Map(this.credentials);
      const pendingAuthorizations = new Map(this.pendingAuthorizations);
      const authorizationCallbacks = new Map(this.authorizationCallbacks);
      try {
        const normalizedState = state.trim();
        const callback = this.authorizationCallbacks.get(normalizedState) ?? null;
        if (!callback) return null;
        this.authorizationCallbacks.delete(normalizedState);
        await this.persist();
        return callback;
      } catch (error) {
        this.credentials = credentials;
        this.pendingAuthorizations = pendingAuthorizations;
        this.authorizationCallbacks = authorizationCallbacks;
        throw error;
      }
    });
  }

  private ensureLoaded(): void {
    this.operations.assertAvailable();
    if (!this.loaded) throw new Error("OAuth store is not loaded; await LarkUserOAuthStore.open()");
  }

  private async load(): Promise<void> {
    const raw = await readOptionalFile(this.filePath);
    if (raw !== null) {
      await ensurePrivateFileAsync(this.filePath);
      const parsed = LarkUserOAuthStorePayloadSchema.parse(JSON.parse(raw) as unknown);
      this.credentials = new Map(parsed.credentials.map((entry) => [entry.appId, entry]));
      this.pendingAuthorizations = new Map(
        parsed.pendingAuthorizations.map((entry) => [entry.state, entry]),
      );
      this.authorizationCallbacks = new Map(
        parsed.authorizationCallbacks.map((entry) => [entry.state, entry]),
      );
    }
    this.loaded = true;
  }

  private async persist(): Promise<void> {
    const payload = LarkUserOAuthStorePayloadSchema.parse({
      version: LARK_USER_OAUTH_STORE_VERSION,
      credentials: [...this.credentials.values()],
      pendingAuthorizations: [...this.pendingAuthorizations.values()],
      authorizationCallbacks: [...this.authorizationCallbacks.values()],
    });
    await writePrivateFileAtomic(this.filePath, `${JSON.stringify(payload, null, 2)}\n`);
  }
}
