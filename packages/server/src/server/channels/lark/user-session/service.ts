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
          result.login = await this.accounts.start(action.region);
          break;
        case "login_poll":
          result.login = await this.accounts.poll(action.loginId);
          await this.runtime.refresh();
          break;
        case "login_cancel":
          result.login = this.accounts.cancel(action.loginId);
          break;
        case "import":
          await this.accounts.import(action.region, action.cookie);
          await this.runtime.refresh();
          break;
        case "logout":
          await this.store.disconnect(action.accountId);
          await this.runtime.refresh();
          break;
        case "chats":
          result = await this.runtime.chats(action.accountId, action);
          break;
        case "users":
          result.users = await this.runtime.users(action.accountId, action.userIds);
          break;
        case "user_search":
          result.users = await this.runtime.searchUsers(action.accountId, action.queries);
          break;
        case "save":
          await this.store.saveMode(action.mode, action.modeId);
          await this.runtime.refresh();
          break;
        case "set_enabled":
          await this.store.setEnabled(action.modeId, action.enabled);
          await this.runtime.refresh();
          break;
        case "delete":
          await this.store.deleteMode(action.modeId);
          break;
        case "tasks":
          result.tasks = this.store.tasks(action.modeId, action.limit);
          break;
        case "review":
          await this.runtime.review(action.taskId, action.decision, action.body);
          break;
        case "retry":
          await this.runtime.retry(action.taskId);
          break;
        case "save_draft":
          await this.runtime.saveDraft(action.taskId, action.body);
          break;
        case "task_batch":
          await this.runtime.manageTasks(action.modeId, action.taskIds, action.operation);
          result.tasks = this.store.tasks(action.modeId, 500);
          break;
        case "scan":
          await this.runtime.scan(
            action.modeId,
            action.lookbackMinutes,
            action.excludeRecentMinutes,
          );
          result.tasks = this.store.tasks(action.modeId, 500);
          break;
      }
      return { requestId, ...this.store.snapshot(), ...result, error: null };
    } catch (error) {
      return { requestId, ...this.store.snapshot(), error: safePersonalError(error) };
    }
  }
}
