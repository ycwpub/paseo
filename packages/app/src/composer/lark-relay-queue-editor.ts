import type {
  LarkRelayQueueAction,
  LarkRelayQueueMessageTarget,
  LarkRelayQueueMutateResponse,
} from "@getpaseo/protocol/channel/lark/queue-rpc-schemas";
import type { LarkChannelStatus } from "@getpaseo/protocol/messages";

export type LarkRelayQueueMutationResult = Omit<
  LarkRelayQueueMutateResponse["payload"],
  "requestId"
>;
export interface LarkRelayQueueEditorPorts<Draft> {
  mutate: (request: {
    agentId: string;
    action: LarkRelayQueueAction;
  }) => Promise<LarkRelayQueueMutationResult>;
  readDraft: () => Draft;
  showEdit: (text: string) => void;
  restoreDraft: (draft: Draft) => void;
  publishStatus: (status: LarkChannelStatus) => void;
  scheduleRenewal: (expiresAt: string, renew: () => void) => () => void;
  failureMessage: () => string;
}

export interface LarkRelayQueueEditorState {
  pending: boolean;
  editing: LarkRelayQueueMessageTarget | null;
  error: string | null;
}

export class LarkRelayQueueEditor<Draft> {
  private state: LarkRelayQueueEditorState = { pending: false, editing: null, error: null };
  private listeners = new Set<() => void>();
  private edit: {
    target: LarkRelayQueueMessageTarget;
    token: string;
    expiresAt: string;
    draft: Draft;
  } | null = null;
  private stopRenewal: (() => void) | null = null;
  private disposed = false;
  private generation = 0;

  constructor(
    private agentId: string,
    private ports: LarkRelayQueueEditorPorts<Draft>,
  ) {}

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(next: Partial<LarkRelayQueueEditorState>) {
    if (this.disposed) return;
    this.state = { ...this.state, ...next };
    for (const listener of this.listeners) listener();
  }
  blocksSubmit = () => this.state.pending || this.edit !== null;
  async perform(action: Extract<LarkRelayQueueAction, { type: "remove" | "reorder" | "steer" }>) {
    if (this.disposed || this.blocksSubmit()) return;
    const generation = this.generation;
    this.update({ pending: true, error: null });
    try {
      await this.mutate(action);
      if (generation === this.generation) this.update({ pending: false });
    } catch (error) {
      if (generation === this.generation) this.fail(error);
    }
  }
  activate() {
    this.disposed = false;
  }
  private schedule(expiresAt: string) {
    this.stopRenewal?.();
    this.stopRenewal = this.ports.scheduleRenewal(expiresAt, () => {
      void this.renew();
    });
  }
  async renew() {
    const edit = this.edit;
    if (this.disposed || !edit) return;
    if (this.state.pending) {
      this.schedule(edit.expiresAt);
      return;
    }
    this.update({ pending: true });
    try {
      const result = await this.mutate({ type: "renew", ...edit.target, token: edit.token });
      if (this.edit !== edit || this.disposed) return;
      if (!result.expiresAt) throw new Error(this.ports.failureMessage());
      edit.expiresAt = result.expiresAt;
      this.schedule(result.expiresAt);
      this.update({ pending: false });
    } catch (error) {
      if (this.edit === edit) this.fail(error);
    }
  }
  private release(target: LarkRelayQueueMessageTarget, token: string) {
    // The daemon also expires disconnected leases; cleanup cannot keep an unmounted UI alive.
    void this.ports
      .mutate({ agentId: this.agentId, action: { type: "cancel", ...target, token } })
      .catch(() => {});
  }
  dispose() {
    this.disposed = true;
    this.generation++;
    this.stopRenewal?.();
    this.stopRenewal = null;
    const edit = this.edit;
    this.edit = null;
    this.state = { pending: false, editing: null, error: null };
    if (edit) {
      this.ports.restoreDraft(edit.draft);
      this.release(edit.target, edit.token);
    }
  }
  async cancel() {
    if (this.disposed || this.state.pending || !this.edit) return;
    const edit = this.edit;
    this.update({ pending: true, error: null });
    try {
      await this.mutate({ type: "cancel", ...edit.target, token: edit.token });
      if (this.edit === edit) this.finish(edit);
    } catch (error) {
      if (this.edit !== edit) return;
      // Cancel may outlive the daemon's bounded expired-token history.
      if (
        error instanceof Error &&
        (error.message === "Message is not queued for this Agent" ||
          error.message === "Invalid or expired edit lease")
      ) {
        this.finish(edit);
        return;
      }
      this.fail(error);
    }
  }
  private finish(edit: NonNullable<typeof this.edit>) {
    this.edit = null;
    this.stopRenewal?.();
    this.stopRenewal = null;
    this.ports.restoreDraft(edit.draft);
    this.update({ pending: false, editing: null });
  }
  private async mutate(action: LarkRelayQueueAction) {
    const generation = this.generation;
    const result = await this.ports.mutate({ agentId: this.agentId, action });
    if (result.error) throw new Error(result.error);
    if (result.status && !this.disposed && generation === this.generation)
      this.ports.publishStatus(result.status);
    return result;
  }
  private fail(error: unknown) {
    this.update({
      pending: false,
      error: error instanceof Error ? error.message : this.ports.failureMessage(),
    });
  }
  async begin(message: LarkRelayQueueMessageTarget & { text: string }) {
    if (this.disposed || this.blocksSubmit()) return;
    const generation = this.generation;
    const target = { botId: message.botId, messageId: message.messageId };
    this.update({ pending: true, error: null });
    try {
      const result = await this.mutate({ type: "edit", ...target });
      if (this.disposed || generation !== this.generation) {
        if (result.editToken) this.release(target, result.editToken);
        return;
      }
      if (!result.editToken) throw new Error(this.ports.failureMessage());
      if (!result.expiresAt) {
        this.release(target, result.editToken);
        throw new Error(this.ports.failureMessage());
      }
      this.edit = {
        target,
        token: result.editToken,
        expiresAt: result.expiresAt,
        draft: this.ports.readDraft(),
      };
      const authoritative = result.status?.queuedMessages?.find(
        (row) =>
          row.agentId === this.agentId &&
          row.botId === target.botId &&
          row.messageId === target.messageId,
      );
      this.ports.showEdit(authoritative?.text ?? message.text);
      this.update({ pending: false, editing: target });
      this.schedule(result.expiresAt);
    } catch (error) {
      if (!this.disposed && generation === this.generation) this.fail(error);
    }
  }
  async submit(text: string): Promise<boolean> {
    if (this.state.pending) return true;
    const edit = this.edit;
    if (!edit) return false;
    this.update({ pending: true, error: null });
    try {
      await this.mutate({ type: "save", ...edit.target, token: edit.token, text });
      if (this.edit === edit) this.finish(edit);
    } catch (error) {
      if (this.edit === edit) this.fail(error);
    }
    return true;
  }
}
