import type { AlertTaskAuthBinding, AlertTaskAuthInspection } from "@getpaseo/protocol/messages";

interface InspectionRequest {
  pluginId: string;
  appId: string;
  projectId: string;
  taskId: string;
}
export interface AlertTaskInspectionClient {
  inspectAlertTroubleshooterTask(
    input: InspectionRequest & { validateResource: boolean },
  ): Promise<{ inspection: AlertTaskAuthInspection | null; error: string | null }>;
}
interface InspectionState {
  inspection: AlertTaskAuthInspection | null;
  loading: boolean;
  error: string | null;
}

// A selected card owns one controller. Cleanup invalidates all in-flight replies.
export class AlertTaskInspectionController {
  private version = 0;
  private state: InspectionState = { inspection: null, loading: false, error: null };
  private readonly listeners = new Set<() => void>();
  constructor(
    private readonly request: InspectionRequest,
    private readonly client: AlertTaskInspectionClient,
  ) {}
  getSnapshot = (): InspectionState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private publish(state: InspectionState) {
    this.state = state;
    this.listeners.forEach((listener) => listener());
  }
  invalidate() {
    this.version++;
    this.publish({ inspection: null, loading: false, error: null });
  }
  async inspect(validateResource: boolean) {
    const version = ++this.version;
    this.publish({ inspection: null, loading: true, error: null });
    try {
      const response = await this.client.inspectAlertTroubleshooterTask({
        ...this.request,
        validateResource,
      });
      if (version !== this.version) return;
      this.publish({
        inspection: response.error ? null : response.inspection,
        loading: false,
        error: response.error ? "任务接入诊断失败，请重新连接后再试" : null,
      });
    } catch {
      if (version !== this.version) return;
      this.publish({
        inspection: null,
        loading: false,
        error: "任务接入诊断失败，请重新连接后再试",
      });
    }
  }
}

export function originalAuthorizationTarget(binding?: AlertTaskAuthBinding) {
  if (
    !binding?.appId ||
    binding.source === "unknown" ||
    binding.source === "current_config" ||
    binding.channel === "unknown"
  )
    return null;
  return { appId: binding.appId, botId: binding.botId, channel: binding.channel };
}

export function taskBindingDetails(binding: AlertTaskAuthBinding): [string, string][] {
  return [
    ["来源", binding.source],
    ["App ID", binding.appId ?? "未知"],
    ["Bot ID / 来源", `${binding.botId ?? "未知"} / ${binding.botSource}`],
    ["通道", binding.channel],
    ["BYTEDCLI Profile", binding.bytedcliProfile ?? "未知"],
    ["lark-cli Profile", binding.larkCliProfile ?? "未知"],
    ["凭证修订", binding.credentialRevision ?? "未知"],
    ["OAuth Actor", binding.actorOpenId ?? "未知"],
    ["到期时间", binding.expiresAt ?? "未知"],
  ];
}
