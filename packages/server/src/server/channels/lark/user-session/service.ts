import type {
  LarkUserIdentityAction,
  LarkUserIdentityResponse,
} from "@getpaseo/protocol/channel/lark/user-identity";
import { LarkUserIdentityActionSchema } from "@getpaseo/protocol/channel/lark/user-identity";
import { LarkUserStore } from "./store.js";
import { LarkUserAccounts } from "./accounts.js";
import { LarkUserRuntime } from "./runtime.js";
import { safePersonalError } from "./errors.js";

export class LarkUserIdentityService {
  readonly store: LarkUserStore;
  readonly accounts: LarkUserAccounts;
  readonly runtime: LarkUserRuntime;
  constructor(
    home: string,
    options: Omit<ConstructorParameters<typeof LarkUserRuntime>[0], "store">,
  ) {
    this.store = new LarkUserStore(home);
    this.accounts = new LarkUserAccounts(this.store);
    this.runtime = new LarkUserRuntime({ ...options, store: this.store });
  }
  initialize() {
    return this.store.initialize();
  }
  start() {
    return this.runtime.start();
  }
  async stop() {
    this.accounts.stop();
    await this.runtime.stop();
  }
  private async resolveRecipient(
    action: Extract<
      LarkUserIdentityAction,
      { op: "users" | "user_search" | "p2p_chat" | "chat_members" }
    >,
  ): Promise<Partial<LarkUserIdentityResponse>> {
    switch (action.op) {
      case "users":
        return { users: await this.runtime.users(action.accountId, action.userIds) };
      case "user_search":
        return { users: await this.runtime.searchUsers(action.accountId, action.queries) };
      case "p2p_chat":
        return { p2pChat: await this.runtime.p2pChat(action.accountId, action.userId) };
      case "chat_members":
        return { users: await this.runtime.chatMembers(action.accountId, action.chatId) };
    }
  }
  private async handleAuth(
    action: Extract<
      LarkUserIdentityAction,
      { op: "login_start" | "login_poll" | "login_cancel" | "import" | "logout" }
    >,
  ): Promise<Partial<LarkUserIdentityResponse>> {
    switch (action.op) {
      case "login_start":
        return { login: await this.accounts.start(action.region) };
      case "login_poll": {
        const login = await this.accounts.poll(action.loginId);
        await this.runtime.refresh();
        return { login };
      }
      case "login_cancel":
        return { login: this.accounts.cancel(action.loginId) };
      case "import":
        await this.accounts.import(action.region, action.cookie);
        await this.runtime.refresh();
        return {};
      case "logout":
        await this.store.disconnect(action.accountId);
        await this.runtime.refresh();
        return {};
    }
  }
  private async handleTaskAction(
    action: Extract<
      LarkUserIdentityAction,
      {
        op:
          | "save"
          | "set_enabled"
          | "delete"
          | "tasks"
          | "review"
          | "retry"
          | "save_draft"
          | "task_batch"
          | "scan"
          | "task_review";
      }
    >,
  ): Promise<Partial<LarkUserIdentityResponse>> {
    switch (action.op) {
      case "task_review":
        return {};
      case "save":
        await this.store.saveMode(action.mode, action.modeId);
        await this.runtime.refresh();
        return {};
      case "set_enabled":
        await this.store.setEnabled(action.modeId, action.enabled);
        await this.runtime.refresh();
        return {};
      case "delete":
        await this.store.deleteMode(action.modeId);
        return {};
      case "tasks":
        return { tasks: this.store.tasks(action.modeId, action.limit) };
      case "review":
        await this.runtime.review(action.taskId, action.decision, action.body);
        return {};
      case "retry":
        await this.runtime.retry(action.taskId);
        return {};
      case "save_draft":
        await this.runtime.saveDraft(action.taskId, action.body);
        return {};
      case "task_batch":
        await this.runtime.manageTasks(action.modeId, action.taskIds, action.operation);
        return { tasks: this.store.tasks(action.modeId, 500) };
      case "scan":
        await this.runtime.scan(action.modeId, action.lookbackMinutes, action.excludeRecentMinutes);
        return { tasks: this.store.tasks(action.modeId, 500) };
    }
  }
  async manage(
    requestId: string,
    input: LarkUserIdentityAction,
  ): Promise<LarkUserIdentityResponse> {
    let result: Partial<LarkUserIdentityResponse> = {};
    try {
      const action = LarkUserIdentityActionSchema.parse(input);
      switch (action.op) {
        case "list":
          break;
        case "login_start":
        case "login_poll":
        case "login_cancel":
        case "import":
        case "logout":
          result = await this.handleAuth(action);
          break;
        case "chats":
          result = await this.runtime.chats(action.accountId, action);
          break;
        case "users":
        case "user_search":
        case "p2p_chat":
        case "chat_members":
          result = await this.resolveRecipient(action);
          break;
        default:
          result = await this.handleTaskAction(action);
          break;
      }
      return { requestId, ...this.store.snapshot(), ...result, error: null };
    } catch (error) {
      return { requestId, ...this.store.snapshot(), error: safePersonalError(error) };
    }
  }
}
